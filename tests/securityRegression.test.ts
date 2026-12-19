import assert from 'node:assert/strict';
import test from 'node:test';
import { newGiftCardCode, newId, explicitSalonId } from '../src/lib/salonStore';
import { createRateLimit, resetRateLimits } from '../src/server/rateLimit';

test('salon membership never falls back to another tenant', () => {
  assert.equal(explicitSalonId('salon-a'), 'salon-a');
  assert.equal(explicitSalonId(''), null);
  assert.equal(explicitSalonId(undefined), null);
  assert.equal(explicitSalonId('../other'), null);
});

test('gift card codes and document ids are not four-digit Math.random values', () => {
  const codes = new Set(Array.from({ length: 20 }, () => newGiftCardCode()));
  assert.equal(codes.size, 20);
  for (const code of codes) {
    assert.match(code, /^TL-[A-F0-9]{16}$/);
    assert.equal(code.length >= 10, true);
  }
  assert.match(newId('gc'), /^gc-[0-9a-f-]{36}$/);
});

test('API rate limit rejects a burst from the same client', async () => {
  resetRateLimits();
  const limiter = createRateLimit({ route: 'test-burst', max: 2, windowMs: 60_000 });
  const req = { socket: { remoteAddress: '127.0.0.1' } } as any;
  const statuses: number[] = [];
  const run = () => new Promise<void>((resolve) => {
    const res = {
      setHeader() {},
      status(code: number) {
        statuses.push(code);
        return this;
      },
      json() {
        resolve();
        return this;
      },
    } as any;
    limiter(req, res, () => {
      statuses.push(200);
      resolve();
    });
  });
  await run();
  await run();
  await run();
  assert.deepEqual(statuses, [200, 200, 429]);
});
