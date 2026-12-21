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

function credentialExpired(link: { expiresAt?: unknown }) {
  const expires = expiresAtMs(link.expiresAt);
  if (expires == null) return true;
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

function customerProfile(uid: string, email: string, salonId: string, input: {
  name: string;
  phone: string;
  hairType: string;
  enrollmentCode?: string;
  publicSalonId?: string;
}) {
  return {
    id: uid,
    uid,
    name: input.name,
    email,
    phone: input.phone,
    hairType: input.hairType,
    avatar: '',
    notes: '',
    role: 'customer',
    status: 'active',
    salonId,
    loyaltyPoints: 0,
    loyaltyTier: 'Gold',
    memberSince: new Date().toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
    ...(input.enrollmentCode ? { enrollmentCode: input.enrollmentCode } : {}),
    ...(input.publicSalonId ? { publicSalonId: input.publicSalonId } : {}),
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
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
    if (!link || link.status !== 'active' || typeof link.salonId !== 'string' || !ID.test(link.salonId) || credentialExpired(link)) {
      return res.status(404).json({ error: 'This salon booking link is invalid or unavailable.' });
    }
    const salon = (await options.db.doc(`salons/${link.salonId}`).get()).data();
    return res.json({ linkId, salonName: typeof salon?.name === 'string' ? salon.name : 'Salon' });
  };

  const readPublicSalon: RequestHandler = async (req, res) => {
    const salonId = String(req.params.salonId || '').trim();
    if (!ID.test(salonId)) return res.status(400).json({ error: 'A valid salon is required.' });
    const salon = (await options.db.doc(`salons/${salonId}`).get()).data();
    if (!salon) return res.status(404).json({ error: 'This salon is invalid or unavailable.' });
    return res.json({
      salonId,
      salonName: typeof salon.name === 'string' ? salon.name : 'Salon',
      path: `/?salon=${salonId}`,
    });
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
    const email = verifiedEmail(decoded);
    if (!email) {
      return res.status(403).json({ error: 'Verify this email address before joining a salon.' });
    }
    const enrollmentCode = String(req.body?.enrollmentCode || '').trim().toUpperCase();
    const publicSalonId = String(req.body?.publicSalonId || '').trim();
    const name = String(req.body?.name || '').trim();
    const phone = String(req.body?.phone || '').trim();
    const hairType = String(req.body?.hairType || '').trim();
    if (!name || name.length > 120 || phone.length > 40 || hairType.length > 100) {
      return res.status(400).json({ error: 'A valid salon and profile details are required.' });
    }
    if (req.body?.salonId != null || req.body?.role != null || req.body?.status != null) {
      return res.status(400).json({ error: 'Salon membership and account privileges are assigned by the server.' });
    }
    if (Boolean(enrollmentCode) === Boolean(publicSalonId)) {
      return res.status(400).json({ error: 'Use either a public salon URL or a privileged enrollment credential.' });
    }
    if (enrollmentCode && !LINK.test(enrollmentCode)) {
      return res.status(400).json({ error: 'A valid salon booking link and profile details are required.' });
    }
    if (publicSalonId && !ID.test(publicSalonId)) {
      return res.status(400).json({ error: 'A valid public salon identifier is required.' });
    }

    const userRef = options.db.doc(`users/${decoded.uid}`);
    try {
      const result = await options.db.runTransaction(async (transaction) => {
        const userSnap = await transaction.get(userRef);
        if (userSnap.exists) {
          const profile = userSnap.data() || {};
          return { preserved: true, salonId: profile.salonId, role: profile.role, status: profile.status };
        }

        if (publicSalonId) {
          const salonSnap = await transaction.get(options.db.doc(`salons/${publicSalonId}`));
          if (!salonSnap.exists) {
            throw Object.assign(new Error('This salon is invalid or unavailable.'), { status: 404 });
          }
          transaction.create(userRef, customerProfile(decoded.uid, email, publicSalonId, {
            name, phone, hairType, publicSalonId,
          }));
          return { preserved: false, salonId: publicSalonId, role: 'customer', status: 'active' };
        }

        const linkRef = options.db.doc(`salonEnrollmentLinks/${enrollmentCode}`);
        const linkSnap = await transaction.get(linkRef);
        const link = linkSnap.data();
        if (!linkSnap.exists || link?.status !== 'active' || typeof link.salonId !== 'string' || !ID.test(link.salonId)) {
          throw Object.assign(new Error('This salon booking link is invalid or unavailable.'), { status: 404 });
        }
        if (credentialExpired(link)) {
          throw Object.assign(new Error('This salon invitation has expired.'), { status: 403 });
        }
        if (link.type === 'invite') {
          if (typeof link.email !== 'string' || link.email !== email) {
            throw Object.assign(new Error('Use the same email address that received this invitation.'), { status: 403 });
          }
        } else if (link.type !== 'booking') {
          throw Object.assign(new Error('This salon booking link is invalid or unavailable.'), { status: 404 });
        }
        transaction.create(userRef, customerProfile(decoded.uid, email, link.salonId, {
          name, phone, hairType, enrollmentCode,
        }));
        transaction.update(linkRef, { status: 'used', usedByUid: decoded.uid, updatedAt: FieldValue.serverTimestamp() });
        return { preserved: false, salonId: link.salonId as string, role: 'customer', status: 'active' };
      });
      return res.json({ ok: true, ...result });
    } catch (error: any) {
      if (error?.code === 6 || error?.code === 'already-exists') {
        const profile = (await userRef.get()).data() || {};
        return res.json({ ok: true, preserved: true, salonId: profile.salonId, role: profile.role, status: profile.status });
      }
      return res.status(error.status || 500).json({ error: error.message || 'Salon enrollment failed.' });
    }
  };

  return { createBookingLink, createCustomerInvite, readBookingLink, readPublicSalon, registerCustomer, revokeEnrollmentLink };
}
