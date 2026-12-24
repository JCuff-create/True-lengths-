/**
 * Second independent audit unit checks. These assert the secure outcome.
 * Failures are findings. Application code is not modified by this file.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { authenticatedAvatarRequest, isPrivateAvatarUrl } from '../src/components/common/AvatarImage';
import { isValidAvatarUrl } from '../src/lib/avatarUpload';
import { personalProfilePatch } from '../src/lib/personalProfile';
import { privateAvatarApiUrl } from '../src/server/avatarAccess';
import { createEnrollmentHandlers } from '../src/server/enrollment';
import { createGiftCardHandlers } from '../src/server/giftCards';
import { createRateLimit } from '../src/server/rateLimit';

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

function enrollmentStore(link: Record<string, unknown>) {
  const store = new Map<string, Record<string, unknown>>();
  store.set(`salonEnrollmentLinks/${link.linkId}`, link);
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
  return { store, db };
}

test('IA-01 avatar token attachment stays on same-origin private routes', () => {
  const previous = globalThis.window;
  globalThis.window = { location: { origin: 'https://salon.example' } } as any;
  try {
    assert.equal(authenticatedAvatarRequest('/api/avatars/user-1')?.url, '/api/avatars/user-1');
    assert.equal(authenticatedAvatarRequest('https://salon.example/api/avatars/user-1')?.url, '/api/avatars/user-1');
    const attacks = [
      'https://attacker.example/api/avatars/user-1',
      '//attacker.example/api/avatars/user-1',
      'https://salon.example.attacker.example/api/avatars/user-1',
      'https://attacker.example\\@salon.example/api/avatars/user-1',
      'https://salon.example/api/avatars/user-1?next=https://attacker.example',
      'https://salon.example/api/avatars/../users/user-1',
      '/api/avatars/user-1/../../admin',
      'javascript:alert(1)',
      'https://salon.example/api/avatars/user-1#https://attacker.example',
    ];
    for (const src of attacks) {
      assert.equal(isPrivateAvatarUrl(src), false, src);
      assert.equal(authenticatedAvatarRequest(src), null, src);
    }
  } finally {
    globalThis.window = previous;
  }
});

test('IA-01 stored avatar URLs reject foreign hosts and download tokens', () => {
  assert.equal(isValidAvatarUrl('https://attacker.example/api/avatars/user-1'), false);
  assert.equal(isValidAvatarUrl('https://firebasestorage.googleapis.com/v0/b/bucket/o/users%2Fuser-1%2Favatar?alt=media&token=abc'), false);
  assert.throws(() => personalProfilePatch({ avatar: 'https://attacker.example/photo.jpg' }));
});

test('IA-05 private avatar URLs ignore forwarded host and request host', () => {
  const req = {
    protocol: 'https',
    get(name: string) {
      if (name === 'x-forwarded-host') return 'attacker.example';
      if (name === 'x-forwarded-proto') return 'https';
      if (name === 'host') return 'attacker.example';
      return undefined;
    },
  };
  const relative = privateAvatarApiUrl(req as any, 'user-1', {});
  assert.equal(relative, '/api/avatars/user-1');
  const configured = privateAvatarApiUrl(req as any, 'user-1', { APP_URL: 'https://salon.example' });
  assert.equal(configured, '/api/avatars/user-1');
  assert.equal(configured.includes('attacker.example'), false);
  assert.equal(configured.includes('salon.example'), false);
});

test('IA-02 invite enrollment fails closed without a verified matching email', async () => {
  const cases = [
    { uid: 'no-email', token: { uid: 'no-email' } },
    { uid: 'unverified', token: { uid: 'unverified', email: 'invited@example.com', email_verified: false } },
    { uid: 'mismatch', token: { uid: 'mismatch', email: 'other@example.com', email_verified: true } },
  ];
  for (const entry of cases) {
    const { store, db } = enrollmentStore({
      linkId: 'CI-SECOND01',
      salonId: 'salon-a',
      type: 'invite',
      email: 'invited@example.com',
      status: 'active',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const handlers = createEnrollmentHandlers({
      db: db as any,
      verifyToken: async () => entry.token as any,
    });
    const response = mockRes();
    await handlers.registerCustomer(
      { header: () => 'Bearer token', body: { enrollmentCode: 'CI-SECOND01', name: 'Attacker' } } as any,
      response.res as any,
      (() => undefined) as any
    );
    assert.equal(response.result.statusCode, 403, entry.uid);
    assert.equal(store.has(`users/${entry.uid}`), false, entry.uid);
  }
});

test('legacy invitations without expiresAt must not remain usable', async () => {
  const { store, db } = enrollmentStore({
    linkId: 'CI-LEGACY01',
    salonId: 'salon-a',
    type: 'invite',
    email: 'invited@example.com',
    status: 'active',
  });
  const handlers = createEnrollmentHandlers({
    db: db as any,
    verifyToken: async () => ({ uid: 'invitee-legacy', email: 'invited@example.com', email_verified: true }),
  });
  const response = mockRes();
  await handlers.registerCustomer(
    { header: () => 'Bearer token', body: { enrollmentCode: 'CI-LEGACY01', name: 'Invitee' } } as any,
    response.res as any,
    (() => undefined) as any
  );
  assert.equal(response.result.statusCode, 403);
  assert.equal(store.has('users/invitee-legacy'), false);
});

test('booking links must not enroll an unverified account', async () => {
  const { store, db } = enrollmentStore({
    linkId: 'BK-SECOND01',
    salonId: 'salon-a',
    type: 'booking',
    status: 'active',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const handlers = createEnrollmentHandlers({
    db: db as any,
    verifyToken: async () => ({ uid: 'walker', email: 'walker@example.com', email_verified: false }),
  });
  const response = mockRes();
  await handlers.registerCustomer(
    { header: () => 'Bearer token', body: { enrollmentCode: 'BK-SECOND01', name: 'Walker' } } as any,
    response.res as any,
    (() => undefined) as any
  );
  assert.equal(response.result.statusCode, 403);
  assert.equal(store.has('users/walker'), false);
});

test('booking links must not remain reusable after the first enrollment', async () => {
  const { store, db } = enrollmentStore({
    linkId: 'BK-REUSE01',
    salonId: 'salon-a',
    type: 'booking',
    status: 'active',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const first = createEnrollmentHandlers({
    db: db as any,
    verifyToken: async () => ({ uid: 'first-user', email: 'first@example.com', email_verified: true }),
  });
  const firstResponse = mockRes();
  await first.registerCustomer(
    { header: () => 'Bearer token', body: { enrollmentCode: 'BK-REUSE01', name: 'First' } } as any,
    firstResponse.res as any,
    (() => undefined) as any
  );
  assert.equal(firstResponse.result.statusCode, 200);
  const second = createEnrollmentHandlers({
    db: db as any,
    verifyToken: async () => ({ uid: 'second-user', email: 'second@example.com', email_verified: true }),
  });
  const response = mockRes();
  await second.registerCustomer(
    { header: () => 'Bearer token', body: { enrollmentCode: 'BK-REUSE01', name: 'Second' } } as any,
    response.res as any,
    (() => undefined) as any
  );
  assert.equal(response.result.statusCode === 403 || response.result.statusCode === 404, true);
  assert.equal(store.has('users/second-user'), false);
});

test('production gift-card checkout remains fail closed', async () => {
  let writes = 0;
  const handlers = createGiftCardHandlers({
    db: {
      doc: () => ({
        get: async () => ({ data: () => ({ role: 'customer', status: 'active', salonId: 'salon-a' }) }),
        set: async () => {
          writes += 1;
        },
      }),
    } as any,
    verifyToken: async () => ({ uid: 'customer-a' }),
    webhookSecret: undefined,
    allowEmulatorPay: false,
    purchaseEnabled: false,
  });
  const checkout = mockRes();
  await handlers.checkout(
    { header: () => 'Bearer token', body: { amount: 50, recipientName: 'Pat', currency: 'USD' } } as any,
    checkout.res as any,
    (() => undefined) as any
  );
  assert.equal(checkout.result.statusCode, 503);
  assert.equal(writes, 0);
});

test('rate limits should key authenticated callers by verified identity, not only IP', async () => {
  const limiter = createRateLimit({ route: 'second-audit', max: 1, windowMs: 60_000 });
  const first = mockRes();
  let firstNext = false;
  await limiter(
    { ip: '203.0.113.10', socket: {}, header: () => 'Bearer user-a' } as any,
    first.res as any,
    (() => {
      firstNext = true;
    }) as any
  );
  const second = mockRes();
  let secondNext = false;
  await limiter(
    { ip: '203.0.113.10', socket: {}, header: () => 'Bearer user-b' } as any,
    second.res as any,
    (() => {
      secondNext = true;
    }) as any
  );
  assert.equal(firstNext, true);
  assert.equal(secondNext, true, 'A second authenticated user on the same IP must not inherit the first user bucket');
});
