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
const BOOKING_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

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

function invitationExpired(link: { expiresAt?: unknown; type?: unknown }) {
  const expires = expiresAtMs(link.expiresAt);
  // Customer invitations without an expiry are legacy credentials and fail closed.
  // Booking links issued before this change may lack expiresAt; new links always receive one.
  if (expires == null) return link.type !== 'booking';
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

function verifiedEmail(decoded: { email?: string; email_verified?: boolean }) {
  const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  return decoded.email_verified === true && email ? email : '';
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
    const expiresAt = new Date(Date.now() + BOOKING_LINK_TTL_MS).toISOString();
    await options.db.doc(`salonEnrollmentLinks/${linkId}`).set({
      linkId,
      salonId: owner.salonId,
      type: 'booking',
      status: 'active',
      createdByUid: decoded.uid,
      expiresAt,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return res.json({ linkId, salonId: owner.salonId, path: `/?salonLink=${linkId}`, expiresAt });
  };

  const readBookingLink: RequestHandler = async (req, res) => {
    const linkId = String(req.params.linkId || '').trim().toUpperCase();
    if (!LINK.test(linkId)) return res.status(400).json({ error: 'A valid salon booking link is required.' });
    const link = (await options.db.doc(`salonEnrollmentLinks/${linkId}`).get()).data();
    if (!link || link.status !== 'active' || typeof link.salonId !== 'string' || !ID.test(link.salonId) || invitationExpired(link)) {
      return res.status(404).json({ error: 'This salon booking link is invalid or unavailable.' });
    }
    const salon = (await options.db.doc(`salons/${link.salonId}`).get()).data();
    return res.json({ linkId, salonName: typeof salon?.name === 'string' ? salon.name : 'Salon' });
  };

  const revokeEnrollmentLink: RequestHandler = async (req, res) => {
    const decoded = await actorFrom(req, options);
    if (!decoded || !ID.test(decoded.uid)) return res.status(401).json({ error: 'Sign in as the salon owner to revoke an enrollment link.' });
    const owner = (await options.db.doc(`users/${decoded.uid}`).get()).data();
    if (owner?.role !== 'owner' || owner.status !== 'active' || typeof owner.salonId !== 'string' || !ID.test(owner.salonId)) {
      return res.status(403).json({ error: 'Only an active salon owner can revoke an enrollment link.' });
    }
    const linkId = String(req.params.linkId || '').trim().toUpperCase();
    if (!LINK.test(linkId)) return res.status(400).json({ error: 'A valid enrollment link is required.' });
    const linkRef = options.db.doc(`salonEnrollmentLinks/${linkId}`);
    const link = (await linkRef.get()).data();
    if (!link || link.salonId !== owner.salonId) {
      return res.status(404).json({ error: 'This enrollment link is invalid or unavailable.' });
    }
    if (link.status !== 'active') {
      return res.status(409).json({ error: 'This enrollment link is no longer active.' });
    }
    await linkRef.update({
      status: 'revoked',
      revokedByUid: decoded.uid,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return res.json({ ok: true, linkId, status: 'revoked' });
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
    const email = verifiedEmail(decoded);
    if (!email) {
      return res.status(403).json({ error: 'Verify this email address before joining a salon.' });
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
          email,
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
        transaction.update(linkRef, { status: 'used', usedByUid: decoded.uid, updatedAt: FieldValue.serverTimestamp() });
        return link.salonId as string;
      });
      return res.json({ ok: true, preserved: false, salonId, role: 'customer', status: 'active' });
    } catch (error: any) {
      return res.status(error.status || 500).json({ error: error.message || 'Salon enrollment failed.' });
    }
  };

  return { createBookingLink, createCustomerInvite, readBookingLink, registerCustomer, revokeEnrollmentLink };
}
