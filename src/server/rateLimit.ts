import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
let sharedStore: Firestore | null = null;

export function useDistributedRateLimitStore(db: Firestore | null) {
  sharedStore = db;
}

function clientIp(req: { ip?: string; socket: { remoteAddress?: string } }): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function bearer(req: { header?: (name: string) => string | undefined; headers?: { authorization?: string } }): string | null {
  const header = req.header?.('authorization') || req.headers?.authorization;
  return header?.match(/^Bearer (\S+)$/)?.[1] || null;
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

async function consume(route: string, key: string, max: number, windowMs: number) {
  return (await consumeShared(route, key, max, windowMs)) || consumeMemory(key, max, windowMs);
}

async function callerUid(
  req: { header?: (name: string) => string | undefined; headers?: { authorization?: string } },
  verifyToken?: (token: string) => Promise<{ uid: string }>
): Promise<string | null> {
  const token = bearer(req);
  if (!token) return null;
  if (verifyToken) {
    try {
      const decoded = await verifyToken(token);
      return typeof decoded.uid === 'string' && decoded.uid ? decoded.uid : null;
    } catch {
      return null;
    }
  }
  return createHash('sha256').update(token).digest('hex');
}

/** Shared Firestore throttle for multi-instance deploys; memory fallback for unit tests. */
export function createRateLimit(options: {
  route: string;
  max: number;
  windowMs: number;
  verifyToken?: (token: string) => Promise<{ uid: string }>;
}): RequestHandler {
  return async (req, res, next) => {
    try {
      const ip = clientIp(req);
      const uid = await callerUid(req, options.verifyToken);
      const ipMax = uid ? Math.max(options.max * 20, options.max + 1) : options.max;
      const ipResult = await consume(options.route, `${options.route}:ip:${ip}`, ipMax, options.windowMs);
      if (!ipResult.allowed) {
        res.setHeader('Retry-After', String(ipResult.retryAfter));
        res.status(429).json({ error: 'Too many requests. Please wait and try again.' });
        return;
      }
      if (uid) {
        const accountResult = await consume(options.route, `${options.route}:uid:${uid}`, options.max, options.windowMs);
        if (!accountResult.allowed) {
          res.setHeader('Retry-After', String(accountResult.retryAfter));
          res.status(429).json({ error: 'Too many requests. Please wait and try again.' });
          return;
        }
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
