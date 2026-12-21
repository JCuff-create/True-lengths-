import type { RequestHandler } from 'express';
import type { Auth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';

const ID = /^[A-Za-z0-9_-]{1,128}$/;

type Options = {
  db: Firestore;
  auth: Auth;
  verifyToken: (token: string) => Promise<{ uid: string }>;
  onDisabled?: (uid: string, role: unknown) => Promise<void>;
  onReactivated?: (uid: string, role: unknown) => Promise<void>;
};

function bearer(header?: string) {
  return header?.match(/^Bearer (\S+)$/)?.[1] || null;
}

async function ownerFrom(req: { header: (name: string) => string | undefined }, options: Options) {
  const token = bearer(req.header('authorization'));
  if (!token) return { error: 401 as const, message: 'Owner authentication is required.' };
  try {
    const decoded = await options.verifyToken(token);
    const owner = (await options.db.doc(`users/${decoded.uid}`).get()).data();
    if (owner?.role !== 'owner' || owner.status !== 'active' || typeof owner.salonId !== 'string' || !ID.test(owner.salonId)) {
      return { error: 403 as const, message: 'Only an active salon owner can change account access.' };
    }
    return { uid: decoded.uid, salonId: owner.salonId as string };
  } catch {
    return { error: 401 as const, message: 'Your session expired. Sign in again.' };
  }
}

export async function assertActiveSession(
  db: Firestore,
  auth: Auth,
  uid: string
): Promise<{ ok: true; profile: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  try {
    const user = await auth.getUser(uid);
    if (user.disabled) return { ok: false, status: 403, error: 'This account is disabled.' };
  } catch (error: any) {
    if (error?.code === 'auth/user-not-found') return { ok: false, status: 401, error: 'This account is no longer available.' };
    throw error;
  }
  const profile = (await db.doc(`users/${uid}`).get()).data();
  if (!profile) return { ok: false, status: 403, error: 'No salon profile is linked to this account.' };
  if (profile.status !== 'active') return { ok: false, status: 403, error: 'This account is disabled.' };
  return { ok: true, profile };
}

export function createAccountAccessHandlers(options: Options) {
  const disableAccount: RequestHandler = async (req, res) => {
    const owner = await ownerFrom(req, options);
    if ('error' in owner) return res.status(owner.error).json({ error: owner.message });
    const targetUid = String(req.params.uid || req.body?.targetUid || '').trim();
    if (!ID.test(targetUid) || targetUid === owner.uid) {
      return res.status(400).json({ error: 'A valid account from this salon is required.' });
    }
    const targetRef = options.db.doc(`users/${targetUid}`);
    const target = (await targetRef.get()).data();
    if (!target || target.salonId !== owner.salonId) {
      return res.status(404).json({ error: 'Account not found in this salon.' });
    }
    if (target.role === 'owner') {
      return res.status(403).json({ error: 'Owner accounts cannot be disabled from this action.' });
    }
    await targetRef.update({ status: 'disabled', updatedAt: FieldValue.serverTimestamp() });
    if (target.role === 'stylist') {
      await options.db.doc(`stylists/${targetUid}`).set({ active: false, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      await options.db.doc(`publicStylists/${targetUid}`).set({
        id: targetUid,
        name: String(target.name || 'Stylist'),
        salonId: owner.salonId,
        active: false,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }
    try {
      await options.auth.updateUser(targetUid, { disabled: true });
      await options.auth.revokeRefreshTokens(targetUid);
    } catch (error: any) {
      if (error?.code !== 'auth/user-not-found') throw error;
    }
    await options.onDisabled?.(targetUid, target.role);
    return res.json({ ok: true, uid: targetUid, status: 'disabled', authDisabled: true, tokensRevoked: true });
  };

  const reactivateAccount: RequestHandler = async (req, res) => {
    const owner = await ownerFrom(req, options);
    if ('error' in owner) return res.status(owner.error).json({ error: owner.message });
    const targetUid = String(req.params.uid || req.body?.targetUid || '').trim();
    if (!ID.test(targetUid) || targetUid === owner.uid) {
      return res.status(400).json({ error: 'A valid account from this salon is required.' });
    }
    const targetRef = options.db.doc(`users/${targetUid}`);
    const target = (await targetRef.get()).data();
    if (!target || target.salonId !== owner.salonId) {
      return res.status(404).json({ error: 'Account not found in this salon.' });
    }
    if (target.role === 'owner') {
      return res.status(403).json({ error: 'Owner accounts cannot be reactivated from this action.' });
    }
    try {
      await options.auth.updateUser(targetUid, { disabled: false });
    } catch (error: any) {
      if (error?.code !== 'auth/user-not-found') throw error;
    }
    await targetRef.update({ status: 'active', updatedAt: FieldValue.serverTimestamp() });
    if (target.role === 'stylist') {
      await options.db.doc(`stylists/${targetUid}`).set({ active: true, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      await options.db.doc(`publicStylists/${targetUid}`).set({ active: true, salonId: owner.salonId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    await options.onReactivated?.(targetUid, target.role);
    return res.json({ ok: true, uid: targetUid, status: 'active', authDisabled: false });
  };

  return { disableAccount, reactivateAccount };
}
