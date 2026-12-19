import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
let sharedStore: Firestore | null = null;

export function useDistributedRateLimitStore(db: Firestore | null) {
  sharedStore = db;
}

function clientKey(req: { ip?: string; socket: { remoteAddress?: string } }, route: string): string {
  return `${route}:${req.ip || req.socket.remoteAddress || 'unknown'}`;
}

function documentId(key: string) {
  return createHash('sha256').update(key).digest('hex');
}

async function consumeShared(route: string, key: string, max: number, windowMs: number) {
  if (!sharedStore) return null;
  const ref = sharedStore.doc(`apiRateLimits/${documentId(key)}`);
  return sharedStore.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const now = Date.now();
    const current = snapshot.data() as Bucket | undefined;
    if (!current || current.resetAt <= now) {
      transaction.set(ref, { route, count: 1, resetAt: now + windowMs });
      return { allowed: true, retryAfter: 0 };
    }
    if (current.count >= max) {
      return { allowed: false, retryAfter: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) };
    }
    transaction.update(ref, { count: current.count + 1 });
    return { allowed: true, retryAfter: 0 };
  });
}

function consumeMemory(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const current = buckets.get(key);
  if (!current || current.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfter: 0 };
  }
  current.count += 1;
  if (current.count > max) {
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) };
  }
  return { allowed: true, retryAfter: 0 };
}

/** Shared Firestore throttle for multi-instance deploys; memory fallback for unit tests. */
export function createRateLimit(options: {
  route: string;
  max: number;
  windowMs: number;
}): RequestHandler {
  return async (req, res, next) => {
    try {
      const key = clientKey(req, options.route);
      const result = (await consumeShared(options.route, key, options.max, options.windowMs))
        || consumeMemory(key, options.max, options.windowMs);
      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfter));
        res.status(429).json({ error: 'Too many requests. Please wait and try again.' });
        return;
      }
      next();
    } catch {
      res.status(503).json({ error: 'Request throttling is unavailable. Please retry.' });
    }
  };
}

export function resetRateLimits(): void {
  buckets.clear();
}
