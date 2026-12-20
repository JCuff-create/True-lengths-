import type { RequestHandler } from 'express';
import type { DocumentReference, Firestore, Transaction } from 'firebase-admin/firestore';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { createHash, randomUUID } from 'node:crypto';

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

type Options = {
  db: Firestore;
  verifyToken: (token: string) => Promise<{ uid: string }>;
};

type Owner = { uid: string; salonId: string };

function bearer(header?: string) {
  return header?.match(/^Bearer (\S+)$/)?.[1] || null;
}

function inviteId() {
  return `TL-${randomUUID().replace(/-/g, '').toUpperCase()}`;
}

function normalizeEmail(value: unknown) {
  return String(value || '').trim().toLowerCase();
}

function lockId(salonId: string, email: string) {
  return createHash('sha256').update(`${salonId}\n${email}`).digest('hex');
}

function httpError(status: number, message: string) {
  return Object.assign(new Error(message), { status });
}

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

function isLivePending(invite: Record<string, unknown> | undefined) {
  if (!invite || invite.status !== 'pending') return false;
  const expires = expiresAtMs(invite.expiresAt);
  return expires != null && Number.isFinite(expires) && expires > Date.now();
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

async function requireOwner(transaction: Transaction, options: Options, owner: Owner) {
  const snapshot = await transaction.get(options.db.doc(`users/${owner.uid}`));
  const profile = snapshot.data();
  if (!snapshot.exists || profile?.role !== 'owner' || profile.status !== 'active' || profile.salonId !== owner.salonId) {
    throw httpError(403, 'Only an active salon owner can manage staff invitations.');
  }
}

function pendingQuery(options: Options, salonId: string, email: string) {
  return options.db.collection('staffInvites')
    .where('salonId', '==', salonId)
    .where('email', '==', email)
    .where('status', '==', 'pending');
}

async function loadPendingInvites(
  transaction: Transaction,
  options: Options,
  salonId: string,
  email: string,
  extraRefs: DocumentReference[] = []
) {
  const lockRef = options.db.doc(`staffInviteLocks/${lockId(salonId, email)}`);
  const [lockSnap, pendingSnap, ...extraSnaps] = await Promise.all([
    transaction.get(lockRef),
    transaction.get(pendingQuery(options, salonId, email)),
    ...extraRefs.map((ref) => transaction.get(ref)),
  ]);
  const pending = pendingSnap.docs.map((docSnap) => ({ ref: docSnap.ref, data: docSnap.data() as Record<string, unknown> }));
  const lockInviteId = typeof lockSnap.data()?.pendingInviteId === 'string' ? String(lockSnap.data()?.pendingInviteId) : '';
  if (lockInviteId && ID.test(lockInviteId) && !pending.some((invite) => invite.ref.id === lockInviteId)) {
    const lockedRef = options.db.doc(`staffInvites/${lockInviteId}`);
    const lockedSnap = await transaction.get(lockedRef);
    if (lockedSnap.exists) pending.push({ ref: lockedRef, data: lockedSnap.data() as Record<string, unknown> });
  }
  return { lockRef, pending, extraSnaps };
}

function livePending(pending: { ref: DocumentReference; data: Record<string, unknown> }[], salonId: string, email: string) {
  return pending.filter((invite) =>
    invite.data.salonId === salonId
    && normalizeEmail(invite.data.email) === email
    && isLivePending(invite.data)
  );
}

function writeAudit(transaction: Transaction, options: Options, entry: Record<string, unknown>) {
  const auditId = randomUUID();
  transaction.set(options.db.doc(`staffInviteAudit/${auditId}`), {
    auditId,
    ...entry,
    createdAt: FieldValue.serverTimestamp(),
  });
}

function sendError(res: { status: (code: number) => { json: (body: unknown) => unknown } }, error: any, fallback: string) {
  return res.status(error?.status || 500).json({ error: error?.status ? error.message : fallback });
}

export function createStaffInviteHandlers(options: Options) {
  const createInvite: RequestHandler = async (req, res) => {
    const owner = await ownerFrom(req, options);
    if ('error' in owner) return res.status(owner.error).json({ error: owner.message });
    const name = String(req.body?.name || '').trim();
    const email = normalizeEmail(req.body?.email);
    const phone = String(req.body?.phone || '').trim();
    if (!name || name.length > 120 || !email || email.length > 200 || !email.includes('@') || phone.length > 40) {
      return res.status(400).json({ error: 'A stylist name and email address are required.' });
    }
    if (req.body?.salonId != null || req.body?.role != null || req.body?.status != null) {
      return res.status(400).json({ error: 'Salon membership and invitation privileges are assigned by the server.' });
    }

    try {
      const created = await options.db.runTransaction(async (transaction) => {
        await requireOwner(transaction, options, owner);
        const { lockRef, pending } = await loadPendingInvites(transaction, options, owner.salonId, email);
        if (livePending(pending, owner.salonId, email).length > 0) {
          throw httpError(409, 'A pending staff invitation already exists for this email.');
        }
        for (const invite of pending) {
          if (invite.data.status === 'pending') {
            transaction.update(invite.ref, {
              status: 'revoked',
              revokedByUid: owner.uid,
              updatedAt: FieldValue.serverTimestamp(),
            });
          }
        }
        const id = inviteId();
        const expiresAt = Timestamp.fromDate(new Date(Date.now() + INVITE_TTL_MS));
        transaction.set(options.db.doc(`staffInvites/${id}`), {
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
        transaction.set(lockRef, {
          salonId: owner.salonId,
          email,
          pendingInviteId: id,
          updatedAt: FieldValue.serverTimestamp(),
        });
        writeAudit(transaction, options, {
          salonId: owner.salonId,
          actorUid: owner.uid,
          action: 'create',
          inviteId: id,
          email,
        });
        return { inviteId: id, expiresAt };
      });
      return res.json({
        inviteId: created.inviteId,
        salonId: owner.salonId,
        email,
        role: 'stylist',
        status: 'pending',
        expiresAt: created.expiresAt.toDate().toISOString(),
      });
    } catch (error: any) {
      return sendError(res, error, 'Staff invitation could not be created.');
    }
  };

  const revokeInvite: RequestHandler = async (req, res) => {
    const owner = await ownerFrom(req, options);
    if ('error' in owner) return res.status(owner.error).json({ error: owner.message });
    const inviteIdValue = String(req.params.inviteId || '').trim();
    if (!ID.test(inviteIdValue)) return res.status(400).json({ error: 'A valid staff invitation is required.' });

    try {
      await options.db.runTransaction(async (transaction) => {
        await requireOwner(transaction, options, owner);
        const inviteRef = options.db.doc(`staffInvites/${inviteIdValue}`);
        const inviteSnap = await transaction.get(inviteRef);
        const invite = inviteSnap.data();
        if (!inviteSnap.exists || invite?.salonId !== owner.salonId) {
          throw httpError(404, 'This staff invitation is invalid or unavailable.');
        }
        if (invite.status !== 'pending') {
          throw httpError(409, 'This staff invitation is no longer pending.');
        }
        const email = normalizeEmail(invite.email);
        const lockRef = options.db.doc(`staffInviteLocks/${lockId(owner.salonId, email)}`);
        const lockSnap = await transaction.get(lockRef);
        transaction.update(inviteRef, {
          status: 'revoked',
          revokedByUid: owner.uid,
          updatedAt: FieldValue.serverTimestamp(),
        });
        if (!lockSnap.exists || lockSnap.data()?.pendingInviteId === inviteIdValue) {
          transaction.set(lockRef, {
            salonId: owner.salonId,
            email,
            pendingInviteId: null,
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        writeAudit(transaction, options, {
          salonId: owner.salonId,
          actorUid: owner.uid,
          action: 'revoke',
          inviteId: inviteIdValue,
          email,
        });
      });
      return res.json({ ok: true, inviteId: inviteIdValue, status: 'revoked' });
    } catch (error: any) {
      return sendError(res, error, 'Staff invitation could not be revoked.');
    }
  };

  const reissueInvite: RequestHandler = async (req, res) => {
    const owner = await ownerFrom(req, options);
    if ('error' in owner) return res.status(owner.error).json({ error: owner.message });
    const previousId = String(req.params.inviteId || '').trim();
    if (!ID.test(previousId)) return res.status(400).json({ error: 'A valid staff invitation is required.' });

    try {
      const created = await options.db.runTransaction(async (transaction) => {
        await requireOwner(transaction, options, owner);
        const previousRef = options.db.doc(`staffInvites/${previousId}`);
        const previousSnap = await transaction.get(previousRef);
        const previous = previousSnap.data();
        if (!previousSnap.exists || previous?.salonId !== owner.salonId) {
          throw httpError(404, 'This staff invitation is invalid or unavailable.');
        }
        if (previous.status !== 'pending' && previous.status !== 'revoked') {
          throw httpError(409, 'Only a pending or revoked invitation can be reissued.');
        }
        if (typeof previous.email !== 'string' || typeof previous.name !== 'string') {
          throw httpError(409, 'This staff invitation cannot be reissued.');
        }
        const email = normalizeEmail(previous.email);
        const { lockRef, pending } = await loadPendingInvites(transaction, options, owner.salonId, email);
        const live = livePending(pending, owner.salonId, email);
        if (previous.status === 'revoked' && live.length > 0) {
          throw httpError(409, 'A pending staff invitation already exists for this email.');
        }
        const id = inviteId();
        const expiresAt = Timestamp.fromDate(new Date(Date.now() + INVITE_TTL_MS));
        if (previous.status === 'pending') {
          transaction.update(previousRef, {
            status: 'revoked',
            revokedByUid: owner.uid,
            reissuedAs: id,
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        for (const invite of pending) {
          if (invite.ref.id !== previousId && invite.data.status === 'pending') {
            transaction.update(invite.ref, {
              status: 'revoked',
              revokedByUid: owner.uid,
              reissuedAs: id,
              updatedAt: FieldValue.serverTimestamp(),
            });
          }
        }
        transaction.set(options.db.doc(`staffInvites/${id}`), {
          id,
          inviteId: id,
          name: previous.name,
          email,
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
        transaction.set(lockRef, {
          salonId: owner.salonId,
          email,
          pendingInviteId: id,
          updatedAt: FieldValue.serverTimestamp(),
        });
        writeAudit(transaction, options, {
          salonId: owner.salonId,
          actorUid: owner.uid,
          action: 'reissue',
          inviteId: id,
          previousInviteId: previousId,
          email,
        });
        return { inviteId: id, email, expiresAt };
      });
      return res.json({
        inviteId: created.inviteId,
        previousInviteId: previousId,
        salonId: owner.salonId,
        email: created.email,
        role: 'stylist',
        status: 'pending',
        expiresAt: created.expiresAt.toDate().toISOString(),
      });
    } catch (error: any) {
      return sendError(res, error, 'Staff invitation could not be reissued.');
    }
  };

  return { createInvite, revokeInvite, reissueInvite };
}
