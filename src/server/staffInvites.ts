import type { RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

type Options = {
  db: Firestore;
  verifyToken: (token: string) => Promise<{ uid: string }>;
};

function bearer(header?: string) {
  return header?.match(/^Bearer (\S+)$/)?.[1] || null;
}

function inviteId() {
  return `TL-${randomUUID().replace(/-/g, '').toUpperCase()}`;
}

async function ownerFrom(req: { header: (name: string) => string | undefined }, options: Options) {
  const token = bearer(req.header('authorization'));
  if (!token) return { error: 401 as const, message: 'Sign in as the salon owner to manage staff invitations.' };
  try {
    const decoded = await options.verifyToken(token);
    const owner = (await options.db.doc(`users/${decoded.uid}`).get()).data();
    if (owner?.role !== 'owner' || owner.status !== 'active' || typeof owner.salonId !== 'string' || !ID.test(owner.salonId)) {
      return { error: 403 as const, message: 'Only an active salon owner can manage staff invitations.' };
    }
    return { uid: decoded.uid, salonId: owner.salonId as string };
  } catch {
    return { error: 401 as const, message: 'Your session expired. Sign in again.' };
  }
}

async function writeAudit(options: Options, entry: Record<string, unknown>) {
  const auditId = randomUUID();
  await options.db.doc(`staffInviteAudit/${auditId}`).set({
    auditId,
    ...entry,
    createdAt: FieldValue.serverTimestamp(),
  });
  return auditId;
}

export function createStaffInviteHandlers(options: Options) {
  const createInvite: RequestHandler = async (req, res) => {
    const owner = await ownerFrom(req, options);
    if ('error' in owner) return res.status(owner.error).json({ error: owner.message });
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const phone = String(req.body?.phone || '').trim();
    if (!name || name.length > 120 || !email || email.length > 200 || !email.includes('@') || phone.length > 40) {
      return res.status(400).json({ error: 'A stylist name and email address are required.' });
    }
    if (req.body?.salonId != null || req.body?.role != null || req.body?.status != null) {
      return res.status(400).json({ error: 'Salon membership and invitation privileges are assigned by the server.' });
    }
    const id = inviteId();
    const expiresAt = Timestamp.fromDate(new Date(Date.now() + INVITE_TTL_MS));
    await options.db.doc(`staffInvites/${id}`).set({
      id,
      inviteId: id,
      name,
      email,
      phone,
      role: 'stylist',
      salonId: owner.salonId,
      status: 'pending',
      createdByUid: owner.uid,
      expiresAt,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    await writeAudit(options, {
      salonId: owner.salonId,
      actorUid: owner.uid,
      action: 'create',
      inviteId: id,
      email,
    });
    return res.json({ inviteId: id, salonId: owner.salonId, email, role: 'stylist', status: 'pending', expiresAt: expiresAt.toDate().toISOString() });
  };

  const revokeInvite: RequestHandler = async (req, res) => {
    const owner = await ownerFrom(req, options);
    if ('error' in owner) return res.status(owner.error).json({ error: owner.message });
    const inviteIdValue = String(req.params.inviteId || '').trim();
    if (!ID.test(inviteIdValue)) return res.status(400).json({ error: 'A valid staff invitation is required.' });
    const inviteRef = options.db.doc(`staffInvites/${inviteIdValue}`);
    const invite = (await inviteRef.get()).data();
    if (!invite || invite.salonId !== owner.salonId) {
      return res.status(404).json({ error: 'This staff invitation is invalid or unavailable.' });
    }
    if (invite.status !== 'pending') {
      return res.status(409).json({ error: 'This staff invitation is no longer pending.' });
    }
    await inviteRef.update({
      status: 'revoked',
      revokedByUid: owner.uid,
      updatedAt: FieldValue.serverTimestamp(),
    });
    await writeAudit(options, {
      salonId: owner.salonId,
      actorUid: owner.uid,
      action: 'revoke',
      inviteId: inviteIdValue,
      email: invite.email,
    });
    return res.json({ ok: true, inviteId: inviteIdValue, status: 'revoked' });
  };

  const reissueInvite: RequestHandler = async (req, res) => {
    const owner = await ownerFrom(req, options);
    if ('error' in owner) return res.status(owner.error).json({ error: owner.message });
    const previousId = String(req.params.inviteId || '').trim();
    if (!ID.test(previousId)) return res.status(400).json({ error: 'A valid staff invitation is required.' });
    const previousRef = options.db.doc(`staffInvites/${previousId}`);
    const previous = (await previousRef.get()).data();
    if (!previous || previous.salonId !== owner.salonId) {
      return res.status(404).json({ error: 'This staff invitation is invalid or unavailable.' });
    }
    if (previous.status !== 'pending' && previous.status !== 'revoked') {
      return res.status(409).json({ error: 'Only a pending or revoked invitation can be reissued.' });
    }
    if (typeof previous.email !== 'string' || typeof previous.name !== 'string') {
      return res.status(409).json({ error: 'This staff invitation cannot be reissued.' });
    }
    const id = inviteId();
    const expiresAt = Timestamp.fromDate(new Date(Date.now() + INVITE_TTL_MS));
    const batch = options.db.batch();
    if (previous.status === 'pending') {
      batch.update(previousRef, {
        status: 'revoked',
        revokedByUid: owner.uid,
        reissuedAs: id,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    batch.set(options.db.doc(`staffInvites/${id}`), {
      id,
      inviteId: id,
      name: previous.name,
      email: previous.email,
      phone: typeof previous.phone === 'string' ? previous.phone : '',
      role: 'stylist',
      salonId: owner.salonId,
      status: 'pending',
      createdByUid: owner.uid,
      reissuedFrom: previousId,
      expiresAt,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    await batch.commit();
    await writeAudit(options, {
      salonId: owner.salonId,
      actorUid: owner.uid,
      action: 'reissue',
      inviteId: id,
      previousInviteId: previousId,
      email: previous.email,
    });
    return res.json({
      inviteId: id,
      previousInviteId: previousId,
      salonId: owner.salonId,
      email: previous.email,
      role: 'stylist',
      status: 'pending',
      expiresAt: expiresAt.toDate().toISOString(),
    });
  };

  return { createInvite, revokeInvite, reissueInvite };
}
