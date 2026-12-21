import type { Request, RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';

const ID = /^[A-Za-z0-9_-]{1,128}$/;

type Options = {
  db: Firestore;
  verifyToken: (token: string) => Promise<{ uid: string }>;
  readPrivateAvatar: (uid: string) => Promise<{ bytes: Buffer; contentType: string } | null>;
  readPublicStylistAvatar: (uid: string) => Promise<{ bytes: Buffer; contentType: string } | null>;
};

function bearer(header?: string) {
  return header?.match(/^Bearer (\S+)$/)?.[1] || null;
}

export function publicStylistAvatarPath(uid: string) {
  return `public/stylists/${uid}/avatar`;
}

export function privateAvatarPath(uid: string) {
  return `users/${uid}/avatar`;
}

export function storageMediaUrl(bucket: string, objectPath: string, emulatorHost?: string) {
  const encoded = encodeURIComponent(objectPath);
  if (emulatorHost) return `http://${emulatorHost}/v0/b/${bucket}/o/${encoded}?alt=media`;
  return `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encoded}?alt=media`;
}

const TRUSTED_ORIGIN = /^https?:\/\/[A-Za-z0-9.-]+(?::\d+)?$/;

export function privateAvatarApiUrl(_req: Request | undefined, uid: string, env: Record<string, string | undefined> = process.env) {
  const configured = String(env.APP_URL || '').trim().replace(/\/$/, '');
  if (configured && TRUSTED_ORIGIN.test(configured) && configured !== 'http://MY_APP_URL' && configured !== 'https://MY_APP_URL') {
    return `${configured}/api/avatars/${uid}`;
  }
  return `/api/avatars/${uid}`;
}

export function canReadPrivateAvatar(
  actor: { uid: string; role?: unknown; status?: unknown; salonId?: unknown } | null,
  target: { uid: string; role?: unknown; salonId?: unknown }
) {
  if (!actor || actor.status !== 'active') return false;
  if (actor.uid === target.uid) return true;
  return typeof actor.salonId === 'string'
    && actor.salonId === target.salonId
    && ID.test(actor.salonId)
    && (actor.role === 'owner' || actor.role === 'stylist');
}

export function createAvatarReadHandler(options: Options): RequestHandler {
  return async (req, res) => {
    const targetUid = String(req.params.uid || '').trim();
    if (!ID.test(targetUid)) return res.status(400).json({ error: 'A valid profile is required.' });

    const publicCard = (await options.db.doc(`publicStylists/${targetUid}`).get()).data();
    if (publicCard && publicCard.active !== false) {
      const image = await options.readPublicStylistAvatar(targetUid);
      if (image) {
        res.setHeader('Content-Type', image.contentType);
        res.setHeader('Cache-Control', 'public, max-age=300');
        return res.send(image.bytes);
      }
    }

    const token = bearer(req.header('authorization'));
    if (!token) return res.status(401).json({ error: 'Sign in to view this profile picture.' });
    let actorUid: string;
    try { ({ uid: actorUid } = await options.verifyToken(token)); }
    catch { return res.status(401).json({ error: 'Your session expired. Sign in again.' }); }

    const [actorSnap, targetSnap] = await Promise.all([
      options.db.doc(`users/${actorUid}`).get(),
      options.db.doc(`users/${targetUid}`).get(),
    ]);
    const actor = actorSnap.data();
    const target = targetSnap.data();
    if (!targetSnap.exists || !target) return res.status(404).json({ error: 'Profile picture not found.' });
    if (!canReadPrivateAvatar(actor ? { uid: actorUid, ...actor } : null, { uid: targetUid, ...target })) {
      return res.status(403).json({ error: 'You cannot view this profile picture.' });
    }
    const image = await options.readPrivateAvatar(targetUid);
    if (!image) return res.status(404).json({ error: 'Profile picture not found.' });
    res.setHeader('Content-Type', image.contentType);
    res.setHeader('Cache-Control', 'private, max-age=60');
    return res.send(image.bytes);
  };
}
