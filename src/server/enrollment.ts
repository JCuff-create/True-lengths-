import type { RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const LINK = /^[A-Za-z0-9_-]{8,128}$/;

type Options = {
  db: Firestore;
  verifyToken: (token: string) => Promise<{ uid: string; email?: string; email_verified?: boolean }>;
};

const INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

function expiresAtMs(value: unknown): number | null {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : Number.NaN;
  }
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'object' && value && typeof (value as { toMillis?: () => number }).toMillis === 'function') {
    return (value as { toMillis: () => number }).toMillis();
  }
  return Number.NaN;
}

function invitationExpired(link: { expiresAt?: unknown }) {
  const expires = expiresAtMs(link.expiresAt);
  if (expires == null) return false;
  return !Number.isFinite(expires) || expires <= Date.now();
}

function bearer(header?: string) {
  return header?.match(/^Bearer (\S+)$/)?.[1] || null;
}

async function actorFrom(req: { header: (name: string) => string | undefined }, options: Options) {
  const token = bearer(req.header('authorization'));
  if (!token) return null;
  try {
    return await options.verifyToken(token);
  } catch {
    return null;
  }
}

export function createEnrollmentHandlers(options: Options) {
  const createBookingLink: RequestHandler = async (req, res) => {
    const decoded = await actorFrom(req, options);
    if (!decoded || !ID.test(decoded.uid)) return res.status(401).json({ error: 'Sign in as the salon owner to create a booking link.' });
    const owner = (await options.db.doc(`users/${decoded.uid}`).get()).data();
    if (owner?.role !== 'owner' || owner.status !== 'active' || typeof owner.salonId !== 'string' || !ID.test(owner.salonId)) {
      return res.status(403).json({ error: 'Only an active salon owner can create a booking link.' });
    }
    const linkId = `BK-${randomUUID().replace(/-/g, '').toUpperCase()}`;
    await options.db.doc(`salonEnrollmentLinks/${linkId}`).set({
      linkId,
      salonId: owner.salonId,
      type: 'booking',
      status: 'active',
      createdByUid: decoded.uid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return res.json({ linkId, salonId: owner.salonId, path: `/?salonLink=${linkId}` });
  };

  const readBookingLink: RequestHandler = async (req, res) => {
    const linkId = String(req.params.linkId || '').trim().toUpperCase();
    if (!LINK.test(linkId)) return res.status(400).json({ error: 'A valid salon booking link is required.' });
    const link = (await options.db.doc(`salonEnrollmentLinks/${linkId}`).get()).data();
    if (!link || link.status !== 'active' || typeof link.salonId !== 'string' || !ID.test(link.salonId)) {
      return res.status(404).json({ error: 'This salon booking link is invalid or unavailable.' });
    }
    const salon = (await options.db.doc(`salons/${link.salonId}`).get()).data();
    return res.json({ linkId, salonId: link.salonId, salonName: typeof salon?.name === 'string' ? salon.name : 'Salon' });
  };

  const createCustomerInvite: RequestHandler = async (req, res) => {
    const decoded = await actorFrom(req, options);
    if (!decoded || !ID.test(decoded.uid)) return res.status(401).json({ error: 'Sign in as the salon owner to invite a customer.' });
    const owner = (await options.db.doc(`users/${decoded.uid}`).get()).data();
    if (owner?.role !== 'owner' || owner.status !== 'active' || typeof owner.salonId !== 'string' || !ID.test(owner.salonId)) {
      return res.status(403).json({ error: 'Only an active salon owner can invite a customer.' });
    }
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email || email.length > 200 || !email.includes('@')) {
      return res.status(400).json({ error: 'A customer email address is required.' });
    }
    if (req.body?.salonId != null) {
      return res.status(400).json({ error: 'Salon membership is assigned by the invitation.' });
    }
    const linkId = `CI-${randomUUID().replace(/-/g, '').toUpperCase()}`;
    await options.db.doc(`salonEnrollmentLinks/${linkId}`).set({
      linkId,
      salonId: owner.salonId,
      type: 'invite',
      email,
      status: 'active',
      createdByUid: decoded.uid,
      expiresAt: new Date(Date.now() + INVITE_TTL_MS).toISOString(),
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return res.json({ linkId, salonId: owner.salonId, email, path: `/?salonLink=${linkId}` });
  };

  const registerCustomer: RequestHandler = async (req, res) => {
    const decoded = await actorFrom(req, options);
    if (!decoded || !ID.test(decoded.uid)) return res.status(401).json({ error: 'Sign in again before creating a salon profile.' });
    const existing = await options.db.doc(`users/${decoded.uid}`).get();
    if (existing.exists) {
      const profile = existing.data() || {};
      return res.json({ ok: true, preserved: true, salonId: profile.salonId, role: profile.role, status: profile.status });
    }
    const linkId = String(req.body?.enrollmentCode || '').trim().toUpperCase();
    const name = String(req.body?.name || '').trim();
    const phone = String(req.body?.phone || '').trim();
    const hairType = String(req.body?.hairType || '').trim();
    if (!LINK.test(linkId) || !name || name.length > 120 || phone.length > 40 || hairType.length > 100) {
      return res.status(400).json({ error: 'A valid salon booking link and profile details are required.' });
    }
    if (req.body?.salonId != null) {
      return res.status(400).json({ error: 'Salon membership is assigned by the booking link.' });
    }
    const linkRef = options.db.doc(`salonEnrollmentLinks/${linkId}`);
    try {
      const salonId = await options.db.runTransaction(async (transaction) => {
        const linkSnap = await transaction.get(linkRef);
        const link = linkSnap.data();
        if (!linkSnap.exists || link?.status !== 'active' || typeof link.salonId !== 'string' || !ID.test(link.salonId)) {
          throw Object.assign(new Error('This salon booking link is invalid or unavailable.'), { status: 404 });
        }
        if (invitationExpired(link)) {
          throw Object.assign(new Error('This salon invitation has expired.'), { status: 403 });
        }
        if (link.type === 'invite') {
          const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
          if (!email || decoded.email_verified !== true) {
            throw Object.assign(new Error('Verify the invited email address before joining this salon.'), { status: 403 });
          }
          if (typeof link.email !== 'string' || link.email !== email) {
            throw Object.assign(new Error('Use the same email address that received this invitation.'), { status: 403 });
          }
        } else if (link.type !== 'booking') {
          throw Object.assign(new Error('This salon booking link is invalid or unavailable.'), { status: 404 });
        }
        transaction.set(options.db.doc(`users/${decoded.uid}`), {
          id: decoded.uid,
          uid: decoded.uid,
          name,
          email: decoded.email || '',
          phone,
          hairType,
          avatar: '',
          notes: '',
          role: 'customer',
          status: 'active',
          salonId: link.salonId,
          loyaltyPoints: 0,
          loyaltyTier: 'Gold',
          memberSince: new Date().toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
          enrollmentCode: linkId,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        if (link.type === 'invite') {
          transaction.update(linkRef, { status: 'used', usedByUid: decoded.uid, updatedAt: FieldValue.serverTimestamp() });
        }
        return link.salonId as string;
      });
      return res.json({ ok: true, preserved: false, salonId, role: 'customer', status: 'active' });
    } catch (error: any) {
      return res.status(error.status || 500).json({ error: error.message || 'Salon enrollment failed.' });
    }
  };

  return { createBookingLink, createCustomerInvite, readBookingLink, registerCustomer };
}
