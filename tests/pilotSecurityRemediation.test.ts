import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnrollmentHandlers } from '../src/server/enrollment';
import { createGiftCardHandlers } from '../src/server/giftCards';
import { createRateLimit, resetRateLimits } from '../src/server/rateLimit';
import { assertProductionRuntime, giftCardEmulatorPayEnabled } from '../src/server/runtimeConfig';
import { createAiAccess } from '../src/server/aiAccess';

function mockRes() {
  const result: { statusCode: number; body: any; headers: Record<string, string> } = {
    statusCode: 200,
    body: undefined,
    headers: {},
  };
  const res = {
    status(code: number) {
      result.statusCode = code;
      return res;
    },
    json(body: unknown) {
      result.body = body;
      return res;
    },
    setHeader(name: string, value: string) {
      result.headers[name] = value;
    },
  };
  return { res, result };
}

test('production runtime rejects emulator configuration', () => {
  assert.throws(
    () => assertProductionRuntime({ NODE_ENV: 'production', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }),
    /Emulator configuration/
  );
  assert.doesNotThrow(() => assertProductionRuntime({ NODE_ENV: 'production' }));
  assert.equal(giftCardEmulatorPayEnabled({
    NODE_ENV: 'production',
    ALLOW_EMULATOR_GIFT_CARD_PAY: '1',
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
  }), false);
  assert.equal(giftCardEmulatorPayEnabled({
    NODE_ENV: 'development',
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
  }), false);
  assert.equal(giftCardEmulatorPayEnabled({
    NODE_ENV: 'development',
    ALLOW_EMULATOR_GIFT_CARD_PAY: '1',
    FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
  }), true);
});

test('expired booking links cannot be read or used for enrollment', async () => {
  const store = new Map<string, Record<string, unknown>>();
  store.set('salonEnrollmentLinks/BK-EXPIRED1', {
    linkId: 'BK-EXPIRED1',
    salonId: 'salon-a',
    type: 'booking',
    status: 'active',
    expiresAt: '2020-01-01T00:00:00.000Z',
  });
  const db = {
    doc(path: string) {
      return {
        path,
        async get() {
          const data = store.get(path);
          return { exists: Boolean(data), data: () => data };
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<unknown>) {
      const tx = {
        async get(ref: { path: string }) {
          const data = store.get(ref.path);
          return { exists: Boolean(data), data: () => data };
        },
        set(ref: { path: string }, data: Record<string, unknown>) {
          store.set(ref.path, data);
        },
        update(ref: { path: string }, data: Record<string, unknown>) {
          store.set(ref.path, { ...(store.get(ref.path) || {}), ...data });
        },
        create(ref: { path: string }, data: Record<string, unknown>) {
          if (store.has(ref.path)) throw Object.assign(new Error('already exists'), { code: 6 });
          store.set(ref.path, data);
        },
      };
      return fn(tx);
    },
  };
  const handlers = createEnrollmentHandlers({
    db: db as any,
    verifyToken: async () => ({ uid: 'walker', email: 'walker@example.com', email_verified: true }),
  });
  const read = mockRes();
  await handlers.readBookingLink({ params: { linkId: 'BK-EXPIRED1' } } as any, read.res as any, (() => undefined) as any);
  assert.equal(read.result.statusCode, 404);
  assert.equal(read.result.body?.salonId, undefined);
  const enroll = mockRes();
  await handlers.registerCustomer(
    { header: () => 'Bearer token', body: { enrollmentCode: 'BK-EXPIRED1', name: 'Walker' } } as any,
    enroll.res as any,
    (() => undefined) as any
  );
  assert.equal(enroll.result.statusCode, 403);
  assert.equal(store.has('users/walker'), false);
});

test('revoked booking links cannot enroll a verified account', async () => {
  const store = new Map<string, Record<string, unknown>>();
  store.set('users/owner-a', { role: 'owner', status: 'active', salonId: 'salon-a' });
  store.set('salonEnrollmentLinks/BK-REVOKE01', {
    linkId: 'BK-REVOKE01',
    salonId: 'salon-a',
    type: 'booking',
    status: 'active',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const db = {
    doc(path: string) {
      return {
        path,
        async get() {
          const data = store.get(path);
          return { exists: Boolean(data), data: () => data };
        },
        async update(data: Record<string, unknown>) {
          store.set(path, { ...(store.get(path) || {}), ...data });
        },
      };
    },
    async runTransaction(fn: (tx: any) => Promise<unknown>) {
      const tx = {
        async get(ref: { path: string }) {
          const data = store.get(ref.path);
          return { exists: Boolean(data), data: () => data };
        },
        set(ref: { path: string }, data: Record<string, unknown>) {
          store.set(ref.path, data);
        },
        update(ref: { path: string }, data: Record<string, unknown>) {
          store.set(ref.path, { ...(store.get(ref.path) || {}), ...data });
        },
        create(ref: { path: string }, data: Record<string, unknown>) {
          if (store.has(ref.path)) throw Object.assign(new Error('already exists'), { code: 6 });
          store.set(ref.path, data);
        },
      };
      return fn(tx);
    },
  };
  const handlers = createEnrollmentHandlers({
    db: db as any,
    verifyToken: async (token: string) => token === 'owner'
      ? { uid: 'owner-a', email: 'owner@example.com', email_verified: true }
      : { uid: 'walker', email: 'walker@example.com', email_verified: true },
  });
  const revoked = mockRes();
  await handlers.revokeEnrollmentLink(
    { header: () => 'Bearer owner', params: { linkId: 'BK-REVOKE01' } } as any,
    revoked.res as any,
    (() => undefined) as any
  );
  assert.equal(revoked.result.statusCode, 200);
  const enroll = mockRes();
  await handlers.registerCustomer(
    { header: () => 'Bearer walker', body: { enrollmentCode: 'BK-REVOKE01', name: 'Walker' } } as any,
    enroll.res as any,
    (() => undefined) as any
  );
  assert.equal(enroll.result.statusCode === 403 || enroll.result.statusCode === 404, true);
  assert.equal(store.has('users/walker'), false);
});

test('gift card adjustments cannot increase a remaining balance', async () => {
  const handlers = createGiftCardHandlers({
    db: {
      doc: (path: string) => ({
        path,
        get: async () => ({
          data: () => path.startsWith('users/')
            ? { role: 'owner', status: 'active', salonId: 'salon-a' }
            : { salonId: 'salon-a', initialBalance: 100, currentBalance: 40 },
        }),
      }),
      runTransaction: async (fn: any) => fn({
        get: async () => ({ exists: true, data: () => ({ salonId: 'salon-a', initialBalance: 100, currentBalance: 40 }) }),
        update() {},
        create() {},
      }),
    } as any,
    verifyToken: async () => ({ uid: 'owner-a' }),
  });
  const response = mockRes();
  await handlers.adjust(
    { header: () => 'Bearer token', body: { cardId: 'gc-a', currentBalance: 80, reason: 'restore spent value' } } as any,
    response.res as any,
    (() => undefined) as any
  );
  assert.equal(response.result.statusCode, 409);
});

test('authenticated rate limits keep a separate per-account bucket on one IP', async () => {
  resetRateLimits();
  const limiter = createRateLimit({
    route: 'pilot-account',
    max: 1,
    windowMs: 60_000,
    verifyToken: async (token) => ({ uid: token }),
  });
  const run = async (token: string) => {
    let nextCalled = false;
    const response = mockRes();
    await limiter(
      { ip: '203.0.113.10', socket: {}, header: () => `Bearer ${token}` } as any,
      response.res as any,
      (() => { nextCalled = true; }) as any
    );
    return { nextCalled, status: response.result.statusCode };
  };
  assert.equal((await run('user-a')).nextCalled, true);
  assert.equal((await run('user-a')).status, 429);
  assert.equal((await run('user-b')).nextCalled, true);
});

test('AI access rejects profiles that are missing active status', async () => {
  const access = createAiAccess({
    db: {
      doc: () => ({
        get: async () => ({ data: () => ({ role: 'customer', salonId: 'salon-a' }) }),
      }),
    } as any,
    verifyToken: async () => ({ uid: 'legacy-ai' }),
  });
  await assert.rejects(
    () => access.authorize('Bearer token', false, new AbortController().signal),
    (error: any) => error.status === 403
  );
});
