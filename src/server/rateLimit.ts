import type { RequestHandler } from 'express';

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();

function clientKey(req: { socket: { remoteAddress?: string } }, route: string): string {
  return `${route}:${req.socket.remoteAddress || 'unknown'}`;
}

/** In-process throttle. Multi-instance production still needs a shared limiter. */
export function createRateLimit(options: {
  route: string;
  max: number;
  windowMs: number;
}): RequestHandler {
  return (req, res, next) => {
    const now = Date.now();
    const key = clientKey(req, options.route);
    const current = buckets.get(key);
    if (!current || current.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }
    current.count += 1;
    if (current.count > options.max) {
      const retryAfter = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ error: 'Too many requests. Please wait and try again.' });
      return;
    }
    next();
  };
}

export function resetRateLimits(): void {
  buckets.clear();
}
