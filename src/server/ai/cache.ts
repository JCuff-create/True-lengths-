import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';

export type CachedReply = { text: string; suggestions: string[] };

export function createSalonResponseCache(db: Firestore, ttlSeconds: number, now: () => number = Date.now) {
  const keyFor = (salonId: string, prompt: string) => createHash('sha256').update(`public\n${salonId}\n${prompt.trim().toLowerCase()}`).digest('hex');
  return {
    async get(salonId: string, prompt: string): Promise<CachedReply | null> {
      const snapshot = await db.doc(`aiResponseCache/${keyFor(salonId, prompt)}`).get();
      const data = snapshot.data();
      if (!snapshot.exists || data?.salonId !== salonId || data?.scope !== 'public') return null;
      const expiresAt = data.expiresAt?.toDate?.() instanceof Date ? data.expiresAt.toDate().getTime() : Date.parse(String(data.expiresAt || ''));
      if (!Number.isFinite(expiresAt) || expiresAt <= now()) return null;
      if (typeof data.text !== 'string' || !data.text.trim()) return null;
      const suggestions = Array.isArray(data.suggestions) ? data.suggestions.filter((entry: unknown) => typeof entry === 'string').slice(0, 3) : [];
      return { text: data.text, suggestions };
    },
    async set(salonId: string, prompt: string, reply: CachedReply) {
      await db.doc(`aiResponseCache/${keyFor(salonId, prompt)}`).set({
        salonId,
        scope: 'public',
        text: reply.text.slice(0, 4000),
        suggestions: reply.suggestions.slice(0, 3),
        expiresAt: new Date(now() + ttlSeconds * 1000),
      });
    },
  };
}

export type SalonResponseCache = ReturnType<typeof createSalonResponseCache>;
