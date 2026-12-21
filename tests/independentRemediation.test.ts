/**
 * Regression tests for the six confirmed independent-audit findings.
 * These assert the secure outcome. Failures before remediation are expected.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { isPrivateAvatarUrl } from '../src/components/common/AvatarImage';
import { isValidAvatarUrl } from '../src/lib/avatarUpload';
import { personalProfilePatch } from '../src/lib/personalProfile';
import { privateAvatarApiUrl } from '../src/server/avatarAccess';
import { createEnrollmentHandlers } from '../src/server/enrollment';
import { createGiftCardHandlers } from '../src/server/giftCards';
import { assertOwnerCanReceiveStock } from '../src/lib/inventoryRestock';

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

test('IA-01 foreign avatar URLs are not treated as authenticated avatar APIs', () => {
  const previous = globalThis.window;
  globalThis.window = { location: { origin: 'https://salon.example' } } as any;
  try {
    assert.equal(isPrivateAvatarUrl('/api/avatars/user-1'), true);
    assert.equal(isPrivateAvatarUrl('https://salon.example/api/avatars/user-1'), true);
    assert.equal(isPrivateAvatarUrl('https://attacker.example/api/avatars/user-1'), false);
    assert.equal(isPrivateAvatarUrl('https://salon.example/api/other/user-1'), false);
  } finally {
    globalThis.window = previous;
  }
});

test('IA-01 authenticated avatar requests stay on trusted application routes', async () => {
  const { authenticatedAvatarRequest } = await import('../src/components/common/AvatarImage');
  const previous = globalThis.window;
  globalThis.window = { location: { origin: 'https://salon.example' } } as any;
  try {
    assert.equal(typeof authenticatedAvatarRequest, 'function');
    assert.deepEqual(authenticatedAvatarRequest('/api/avatars/user-1'), {
      url: '/api/avatars/user-1',
      attachToken: true,
    });
    assert.equal(authenticatedAvatarRequest('https://attacker.example/api/avatars/user-1'), null);
    assert.equal(authenticatedAvatarRequest('https://salon.example/redirect?next=https://attacker.example'), null);
  } finally {
    globalThis.window = previous;
  }
});

test('IA-01 stored avatar references reject foreign avatar API URLs', () => {
  assert.equal(isValidAvatarUrl(''), true);
  assert.equal(isValidAvatarUrl('/api/avatars/user-1'), true);
  assert.equal(isValidAvatarUrl('https://images.unsplash.com/photo-1'), true);
  assert.equal(isValidAvatarUrl('https://attacker.example/api/avatars/user-1'), false);
  assert.equal(isValidAvatarUrl('https://example.com/avatar.jpg'), false);
  assert.throws(
    () => personalProfilePatch({ avatar: 'https://attacker.example/api/avatars/user-1' }),
    /profile photo/
  );
});

test('IA-05 avatar API URLs ignore untrusted forwarded host headers', () => {
  const req = {
    protocol: 'https',
    get(name: string) {
      if (name === 'x-forwarded-host') return 'attacker.example';
      if (name === 'x-forwarded-proto') return 'https';
      if (name === 'host') return 'untrusted-host.example';
      return undefined;
    },
  };
  const previous = process.env.APP_URL;
  process.env.APP_URL = 'https://salon.example';
  try {
    const url = privateAvatarApiUrl(req as any, 'user-1');
    assert.equal(url.includes('attacker.example'), false);
    assert.equal(url.includes('untrusted-host.example'), false);
    assert.match(url, /^(https:\/\/salon\.example)?\/api\/avatars\/user-1$/);
  } finally {
    if (previous === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = previous;
  }
});

test('IA-02 invite enrollment rejects a missing token email', async () => {
  const { store, db } = enrollmentStore({
    linkId: 'CI-INVITE01',
    salonId: 'salon-a',
    type: 'invite',
    email: 'invited@example.com',
    status: 'active',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const handlers = createEnrollmentHandlers({
    db: db as any,
    verifyToken: async () => ({ uid: 'attacker1' }),
  });
  const response = mockRes();
  await handlers.registerCustomer(
    {
      header: () => 'Bearer token',
      body: { enrollmentCode: 'CI-INVITE01', name: 'Attacker', phone: '', hairType: '' },
    } as any,
    response.res as any,
    (() => undefined) as any
  );
  assert.equal(response.result.statusCode, 403);
  assert.equal(store.has('users/attacker1'), false);
});

test('IA-02 invite enrollment rejects an unverified matching email', async () => {
  const { store, db } = enrollmentStore({
    linkId: 'CI-INVITE02',
    salonId: 'salon-a',
    type: 'invite',
    email: 'invited@example.com',
    status: 'active',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const handlers = createEnrollmentHandlers({
    db: db as any,
    verifyToken: async () => ({ uid: 'invitee1', email: 'invited@example.com', email_verified: false }),
  });
  const response = mockRes();
  await handlers.registerCustomer(
    {
      header: () => 'Bearer token',
      body: { enrollmentCode: 'CI-INVITE02', name: 'Invitee', phone: '', hairType: '' },
    } as any,
    response.res as any,
    (() => undefined) as any
  );
  assert.equal(response.result.statusCode, 403);
  assert.equal(store.has('users/invitee1'), false);
});

test('IA-02 invite enrollment rejects an expired invitation', async () => {
  const { store, db } = enrollmentStore({
    linkId: 'CI-INVITE03',
    salonId: 'salon-a',
    type: 'invite',
    email: 'invited@example.com',
    status: 'active',
    expiresAt: '2020-01-01T00:00:00.000Z',
  });
  const handlers = createEnrollmentHandlers({
    db: db as any,
    verifyToken: async () => ({ uid: 'invitee2', email: 'invited@example.com', email_verified: true }),
  });
  const response = mockRes();
  await handlers.registerCustomer(
    {
      header: () => 'Bearer token',
      body: { enrollmentCode: 'CI-INVITE03', name: 'Invitee', phone: '', hairType: '' },
    } as any,
    response.res as any,
    (() => undefined) as any
  );
  assert.equal(response.result.statusCode, 403);
  assert.equal(store.has('users/invitee2'), false);
});

test('IA-04 production gift-card purchasing stays disabled', async () => {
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

test('IA-06 inventory authorization rejects missing salon membership', () => {
  assert.throws(
    () => assertOwnerCanReceiveStock({ role: 'owner', status: 'active' }, 'truelengths-main'),
    /salon/i
  );
  assert.throws(
    () => assertOwnerCanReceiveStock({ role: 'owner', status: 'active', salonId: 'truelengths-main' }, undefined),
    /salon/i
  );
});
