import type { RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { publicStylistResponse } from '../lib/publicStylist';

const ID = /^[A-Za-z0-9_-]{1,128}$/;

export function createPublicStylistHandler(db: Firestore): RequestHandler {
  return async (req, res) => {
    const salonId = String(req.query.salonId || '').trim();
    if (!ID.test(salonId)) return res.status(400).json({ error: 'A valid salon is required.' });
    const snapshot = await db.collection('publicStylists').where('salonId', '==', salonId).limit(201).get();
    if (snapshot.size > 200) return res.status(503).json({ error: 'This salon directory is too large to publish.' });
    const stylists = snapshot.docs
      .map((doc) => publicStylistResponse(doc.data() as Record<string, unknown>, doc.id))
      .filter((stylist) => stylist.active !== false);
    return res.json({ salonId, stylists });
  };
}
