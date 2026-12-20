/**
 * Fourth-audit remediation API checks using genuine Auth emulator ID tokens.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { createGiftCardHandlers } from '../src/server/giftCards.ts';
import { createAccountAccessHandlers } from '../src/server/accountAccess.ts';
import { canUploadAvatar } from '../src/server/avatarAuthorization.ts';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);
assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);

const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || 'demo-truelengths-fourth-audit-api';
const admin = initializeApp({ projectId }, `fourth-rem-${randomUUID()}`);
const auth = getAuth(admin);
const db = getFirestore(admin);
const password = 'password123';
const identities = {};

async function idToken(email) {
  const response = await fetch(
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) }
  );
  const payload = await response.json();
  if (!payload.idToken) throw new Error(`Unable to sign in ${email}: ${JSON.stringify(payload)}`);
  return payload.idToken;
}

async function createIdentity(key, email, profile, verified = true) {
  const user = await auth.createUser({ email, password, emailVerified: verified });
  identities[key] = { uid: user.uid, email, token: await idToken(email) };
  if (profile) await db.doc(`users/${user.uid}`).set({ ...profile, uid: user.uid, id: user.uid, email });
  return identities[key];
}

await createIdentity('ownerA', 'owner-a@fourth-rem.test', { role: 'owner', status: 'active', salonId: 'salon-a', name: 'Owner A' });
await createIdentity('stylistA', 'stylist-a@fourth-rem.test', { role: 'stylist', status: 'active', salonId: 'salon-a', name: 'Stylist A' });
await createIdentity('customerA', 'customer-a@fourth-rem.test', { role: 'customer', status: 'active', salonId: 'salon-a', name: 'Customer A' });
await createIdentity('disabledA', 'disabled-a@fourth-rem.test', { role: 'customer', status: 'disabled', salonId: 'salon-a', name: 'Disabled A' });
await createIdentity('ownerB', 'owner-b@fourth-rem.test', { role: 'owner', status: 'active', salonId: 'salon-b', name: 'Owner B' });
await db.doc('giftCards/gc-a').set({
  id: 'gc-a', salonId: 'salon-a', createdByUid: identities.customerA.uid, initialBalance: 100, currentBalance: 100, status: 'active',
});
await db.doc('giftCards/gc-cents').set({
  id: 'gc-cents', salonId: 'salon-a', createdByUid: identities.customerA.uid, initialBalance: 100, currentBalance: 100.5, status: 'active',
});
await db.doc('staffInvites/TL-PENDINGA1').set({
  inviteId: 'TL-PENDINGA1', salonId: 'salon-a', role: 'stylist', status: 'pending',
  email: 'invitee-a@fourth-rem.test', name: 'Invitee A',
  expiresAt: new Date(Date.now() + 86400000),
});

const verifyToken = (token) => auth.verifyIdToken(token, true);
const giftCards = createGiftCardHandlers({ db, verifyToken, purchaseEnabled: false, allowEmulatorPay: false });
const accounts = createAccountAccessHandlers({ db, auth, verifyToken });
let staffInvites = null;
try {
  const staffInviteModule = await import('../src/server/staffInvites.ts');
  staffInvites = staffInviteModule.createStaffInviteHandlers({ db, verifyToken });
} catch {
  staffInvites = null;
}

const app = express();
app.use(express.json());
app.post('/api/gift-cards/redeem', giftCards.redeem);
app.post('/api/gift-cards/adjust', giftCards.adjust);
app.post('/api/gift-cards/checkout', giftCards.checkout);
app.get('/api/gift-cards/availability', giftCards.availability);
app.post('/api/admin/users/:uid/disable', accounts.disableAccount);
app.post('/api/admin/users/:uid/reactivate', accounts.reactivateAccount);
if (staffInvites) {
  app.post('/api/admin/staff-invites', staffInvites.createInvite);
  app.post('/api/admin/staff-invites/:inviteId/revoke', staffInvites.revokeInvite);
  app.post('/api/admin/staff-invites/:inviteId/reissue', staffInvites.reissueInvite);
} else {
  app.post('/api/admin/staff-invites', (_req, res) => res.status(404).json({ error: 'Staff invitation API is unavailable.' }));
  app.post('/api/admin/staff-invites/:inviteId/revoke', (_req, res) => res.status(404).json({ error: 'Staff invitation API is unavailable.' }));
  app.post('/api/admin/staff-invites/:inviteId/reissue', (_req, res) => res.status(404).json({ error: 'Staff invitation API is unavailable.' }));
}

const server = await new Promise((resolve) => {
  const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
});
const { port } = server.address();

async function request(path, { token, body, method = 'POST' } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

let passed = 0;
let failed = 0;
const failures = [];
async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
    passed += 1;
  } catch (error) {
    console.error(`FAIL  ${name}`);
    console.error(error);
    failed += 1;
    failures.push(name);
  }
}

await check('FA-02 sub-cent, zero, negative, and malformed redemption amounts are rejected', async () => {
  for (const amount of [10.001, 0.001, 0, -4, '12', null]) {
    const response = await request('/api/gift-cards/redeem', {
      token: identities.stylistA.token,
      body: { cardId: 'gc-a', amount, idempotencyKey: `bad-amount-${String(amount)}` },
    });
    assert.equal(response.status, 400, `amount ${String(amount)} status ${response.status}`);
  }
  assert.equal((await db.doc('giftCards/gc-a').get()).data().currentBalance, 100);
});

await check('FA-02 whole-cent redemption preserves ledger, balance, and idempotency', async () => {
  const body = { cardId: 'gc-cents', amount: 10.25, idempotencyKey: 'redeem-cents-1025' };
  const first = await request('/api/gift-cards/redeem', { token: identities.stylistA.token, body });
  const retry = await request('/api/gift-cards/redeem', { token: identities.stylistA.token, body });
  assert.equal(first.status, 200);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.replayed, true);
  assert.equal(first.body.currentBalance, 90.25);
  assert.equal((await db.doc('giftCards/gc-cents').get()).data().currentBalance, 90.25);
  const ledger = await db.collection('giftCardRedemptions').where('cardId', '==', 'gc-cents').get();
  assert.equal(ledger.size, 1);
  assert.equal(ledger.docs[0].data().amount, 10.25);
  assert.equal(ledger.docs[0].data().amountCents, 1025);
});

await check('FA-02 production gift-card checkout remains disabled', async () => {
  const availability = await request('/api/gift-cards/availability', { method: 'GET' });
  const checkout = await request('/api/gift-cards/checkout', {
    token: identities.customerA.token,
    body: { amount: 50, recipientName: 'Pat', currency: 'USD' },
  });
  assert.equal(availability.body.purchaseEnabled, false);
  assert.equal(checkout.status, 503);
});

await check('FA-01 previously issued token cannot act after disable, and reactivation restores access', async () => {
  const victim = await createIdentity('tokenVictim', 'token-victim@fourth-rem.test', {
    role: 'customer', status: 'active', salonId: 'salon-a', name: 'Token Victim',
  });
  const issued = victim.token;
  const disable = await request(`/api/admin/users/${victim.uid}/disable`, { token: identities.ownerA.token, body: {} });
  assert.equal(disable.status, 200);
  let reused;
  try {
    reused = await request('/api/gift-cards/redeem', {
      token: issued,
      body: { cardId: 'gc-a', amount: 5, idempotencyKey: 'disabled-token-redeem' },
    });
  } catch {
    reused = { status: 401 };
  }
  assert.equal(reused.status, 401);
  const disabledProfile = (await db.doc(`users/${victim.uid}`).get()).data();
  assert.equal(disabledProfile.status, 'disabled');
  assert.equal(canUploadAvatar(victim.uid, victim.uid, disabledProfile, disabledProfile), false);
  const reactivate = await request(`/api/admin/users/${victim.uid}/reactivate`, { token: identities.ownerA.token, body: {} });
  assert.equal(reactivate.status, 200);
  const restored = await idToken(victim.email);
  const after = (await db.doc(`users/${victim.uid}`).get()).data();
  assert.equal(after.status, 'active');
  assert.equal(canUploadAvatar(victim.uid, victim.uid, after, after), true);
  assert.equal(typeof restored, 'string');
});

await check('FA-03 owner can create, revoke, and reissue staff invitations on the server', async () => {
  const created = await request('/api/admin/staff-invites', {
    token: identities.ownerA.token,
    body: { name: 'New Stylist', email: 'new-stylist@fourth-rem.test', phone: '555-0199' },
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.role, 'stylist');
  assert.equal(created.body.salonId, 'salon-a');
  const inviteId = created.body.inviteId;
  const stored = (await db.doc(`staffInvites/${inviteId}`).get()).data();
  assert.equal(stored.email, 'new-stylist@fourth-rem.test');
  assert.equal(stored.status, 'pending');

  const revoked = await request(`/api/admin/staff-invites/${inviteId}/revoke`, {
    token: identities.ownerA.token, body: {},
  });
  assert.equal(revoked.status, 200);
  assert.equal((await db.doc(`staffInvites/${inviteId}`).get()).data().status, 'revoked');

  const pending = await request('/api/admin/staff-invites', {
    token: identities.ownerA.token,
    body: { name: 'Reissue Stylist', email: 'reissue-stylist@fourth-rem.test' },
  });
  const reissued = await request(`/api/admin/staff-invites/${pending.body.inviteId}/reissue`, {
    token: identities.ownerA.token, body: {},
  });
  assert.equal(reissued.status, 200);
  assert.notEqual(reissued.body.inviteId, pending.body.inviteId);
  assert.equal((await db.doc(`staffInvites/${pending.body.inviteId}`).get()).data().status, 'revoked');
  assert.equal((await db.doc(`staffInvites/${reissued.body.inviteId}`).get()).data().status, 'pending');
  const audit = await db.collection('staffInviteAudit').where('salonId', '==', 'salon-a').get();
  assert.equal(audit.size >= 3, true);
});

await check('FA-03 cross-salon owner cannot revoke or reissue another salon invitation', async () => {
  const revoke = await request('/api/admin/staff-invites/TL-PENDINGA1/revoke', {
    token: identities.ownerB.token, body: {},
  });
  const reissue = await request('/api/admin/staff-invites/TL-PENDINGA1/reissue', {
    token: identities.ownerB.token, body: {},
  });
  assert.equal(revoke.status, 404);
  assert.equal(reissue.status, 404);
  assert.equal((await db.doc('staffInvites/TL-PENDINGA1').get()).data().status, 'pending');
});

console.log(`RESULT  passed=${passed} failed=${failed}`);
if (failures.length) console.log(`FAILED_CASES  ${failures.join(' | ')}`);
server.close();
await deleteApp(admin);
if (failed) process.exit(1);
