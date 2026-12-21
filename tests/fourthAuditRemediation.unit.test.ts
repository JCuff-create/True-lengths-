/**
 * Fourth-audit remediation unit checks. These assert the secure outcome.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createGiftCardHandlers } from '../src/server/giftCards';
import { giftCardEmulatorPayEnabled } from '../src/server/runtimeConfig';
import { dollarsToCents, centsToDollars, parsePositiveCents } from '../src/server/money';

function mockRes() {
  const result: { statusCode: number; body: any } = { statusCode: 200, body: undefined };
  const res = {
    status(code: number) {
      result.statusCode = code;
      return res;
    },
    json(body: unknown) {
      result.body = body;
      return res;
    },
    setHeader() {
      return res;
    },
  };
  return { res, result };
}

function giftCardHandlers() {
  const writes: string[] = [];
  const handlers = createGiftCardHandlers({
    db: {
      doc(path: string) {
        return {
          path,
          async get() {
            return {
              exists: true,
              data: () => path.startsWith('users/')
                ? { role: 'stylist', status: 'active', salonId: 'salon-a' }
                : { salonId: 'salon-a', currentBalance: 100, initialBalance: 100, status: 'active' },
            };
          },
        };
      },
      async runTransaction(fn: any) {
        writes.push('tx');
        return fn({
          get: async (ref: { path: string }) => {
            if (String(ref.path).startsWith('giftCardRedemptions/')) {
              return { exists: false, data: () => undefined };
            }
            return { exists: true, data: () => ({ salonId: 'salon-a', currentBalance: 100, initialBalance: 100, status: 'active' }) };
          },
          update() { writes.push('update'); },
          create() { writes.push('create'); },
        });
      },
    } as any,
    verifyToken: async () => ({ uid: 'stylist-a' }),
  });
  return { handlers, writes };
}

async function redeem(handlers: ReturnType<typeof createGiftCardHandlers>, body: Record<string, unknown>) {
  const response = mockRes();
  await handlers.redeem(
    {
      header: (name: string) => name.toLowerCase() === 'authorization' ? 'Bearer token' : undefined,
      body,
    } as any,
    response.res as any,
    (() => undefined) as any
  );
  return response.result;
}

test('FA-02 money helpers use integer cents and reject non-cent values', () => {
  assert.equal(dollarsToCents(10), 1000);
  assert.equal(dollarsToCents(10.1), 1010);
  assert.equal(dollarsToCents(10.01), 1001);
  assert.equal(centsToDollars(1001), 10.01);
  assert.equal(dollarsToCents(10.001), null);
  assert.equal(parsePositiveCents(10.001), null);
  assert.equal(parsePositiveCents(0), null);
  assert.equal(parsePositiveCents(-5), null);
  assert.equal(parsePositiveCents('10'), null);
  assert.equal(parsePositiveCents(Number.NaN), null);
  assert.equal(parsePositiveCents(10.25), 1025);
});

test('FA-02 gift-card redemption rejects sub-cent, zero, negative, malformed, and out-of-range amounts', async () => {
  const { handlers, writes } = giftCardHandlers();
  for (const amount of [10.001, 0.001, 0, -1, '10', Number.NaN, Number.POSITIVE_INFINITY, 250.01, 1000000]) {
    const result = await redeem(handlers, { cardId: 'gc-a', amount, idempotencyKey: 'redeem-cents-01' });
    assert.equal(result.statusCode, 400, `amount ${String(amount)}`);
  }
  assert.equal(writes.length, 0);
});

test('FA-02 whole-cent redemption still requires an idempotency key', async () => {
  const { handlers, writes } = giftCardHandlers();
  const missing = await redeem(handlers, { cardId: 'gc-a', amount: 10 });
  assert.equal(missing.statusCode, 400);
  assert.equal(writes.length, 0);
});

test('production gift-card purchasing stays disabled', () => {
  assert.equal(giftCardEmulatorPayEnabled({
    NODE_ENV: 'production',
    ALLOW_EMULATOR_GIFT_CARD_PAY: '1',
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
  }), false);
});
