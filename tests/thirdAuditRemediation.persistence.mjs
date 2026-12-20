/**
 * Third-audit remediation API checks using genuine Auth emulator ID tokens.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { createEnrollmentHandlers } from '../src/server/enrollment.ts';
import { createGiftCardHandlers } from '../src/server/giftCards.ts';
import { createRateLimit } from '../src/server/rateLimit.ts';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);
assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);

const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || 'demo-truelengths-third-audit-api';
const admin = initializeApp({ projectId }, `third-rem-${randomUUID()}`);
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

await createIdentity('ownerA', 'owner-a@third-rem.test', { role: 'owner', status: 'active', salonId: 'salon-a', name: 'Owner A' });
await createIdentity('stylistA', 'stylist-a@third-rem.test', { role: 'stylist', status: 'active', salonId: 'salon-a', name: 'Stylist A' });
await createIdentity('customerA', 'customer-a@third-rem.test', { role: 'customer', status: 'active', salonId: 'salon-a', name: 'Customer A' });
await createIdentity('ownerB', 'owner-b@third-rem.test', { role: 'owner', status: 'active', salonId: 'salon-b', name: 'Owner B' });
await db.doc('salons/salon-a').set({ id: 'salon-a', name: 'Salon A' });
await db.doc('salons/salon-b').set({ id: 'salon-b', name: 'Salon B' });
await db.doc('giftCards/gc-a').set({
  id: 'gc-a', salonId: 'salon-a', createdByUid: identities.customerA.uid, initialBalance: 100, currentBalance: 100, status: 'active',
});
await db.doc('giftCards/gc-delay').set({
  id: 'gc-delay', salonId: 'salon-a', createdByUid: identities.customerA.uid, initialBalance: 100, currentBalance: 100, status: 'active',
});
await db.doc('salonEnrollmentLinks/BK-LEGACY01').set({
  linkId: 'BK-LEGACY01', salonId: 'salon-a', type: 'booking', status: 'active',
});
await db.doc('salonEnrollmentLinks/BK-PRIV-A').set({
  linkId: 'BK-PRIV-A', salonId: 'salon-a', type: 'booking', status: 'active',
  expiresAt: new Date(Date.now() + 86400000).toISOString(),
});
await db.doc('salonEnrollmentLinks/BK-PRIV-B').set({
  linkId: 'BK-PRIV-B', salonId: 'salon-b', type: 'booking', status: 'active',
  expiresAt: new Date(Date.now() + 86400000).toISOString(),
});

const verifyToken = (token) => auth.verifyIdToken(token, true);
const enrollment = createEnrollmentHandlers({ db, verifyToken });
const giftCards = createGiftCardHandlers({ db, verifyToken, purchaseEnabled: false, allowEmulatorPay: false });
const app = express();
app.use(express.json());
if (typeof enrollment.readPublicSalon === 'function') {
  app.get('/api/public/salons/:salonId', enrollment.readPublicSalon);
} else {
  app.get('/api/public/salons/:salonId', (_req, res) => res.status(404).json({ error: 'Public salon registration is unavailable.' }));
}
app.post('/api/enrollment/customer', createRateLimit({ route: 'enrollment-customer', max: 10, windowMs: 60_000, verifyToken }), enrollment.registerCustomer);
app.get('/api/enrollment/links/:linkId', enrollment.readBookingLink);
app.post('/api/gift-cards/redeem', giftCards.redeem);
app.post('/api/gift-cards/checkout', giftCards.checkout);
app.get('/api/gift-cards/availability', giftCards.availability);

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

await check('TA-04 legacy booking links without expiresAt cannot be read or used', async () => {
  const walker = await createIdentity('legacyWalker', 'legacy-walker@third-rem.test', null, true);
  const read = await request('/api/enrollment/links/BK-LEGACY01', { method: 'GET' });
  const enroll = await request('/api/enrollment/customer', {
    token: walker.token,
    body: { enrollmentCode: 'BK-LEGACY01', name: 'Legacy Walker' },
  });
  assert.equal(read.status, 404);
  assert.equal(enroll.status === 403 || enroll.status === 404, true);
  assert.equal((await db.doc(`users/${walker.uid}`).get()).exists, false);
});

await check('TA-02 public salon URL enrolls two verified customers as customers only', async () => {
  const first = await createIdentity('public1', 'public1@third-rem.test', null, true);
  const second = await createIdentity('public2', 'public2@third-rem.test', null, true);
  const salon = await request('/api/public/salons/salon-a', { method: 'GET' });
  assert.equal(salon.status, 200);
  assert.equal(salon.body.salonName, 'Salon A');
  const one = await request('/api/enrollment/customer', {
    token: first.token,
    body: { publicSalonId: 'salon-a', name: 'Public One' },
  });
  const two = await request('/api/enrollment/customer', {
    token: second.token,
    body: { publicSalonId: 'salon-a', name: 'Public Two' },
  });
  assert.equal(one.status, 200);
  assert.equal(two.status, 200);
  assert.equal((await db.doc(`users/${first.uid}`).get()).data().role, 'customer');
  assert.equal((await db.doc(`users/${second.uid}`).get()).data().role, 'customer');
  assert.equal((await db.doc(`users/${first.uid}`).get()).data().salonId, 'salon-a');
  assert.equal((await db.doc(`users/${second.uid}`).get()).data().salonId, 'salon-a');
});

await check('TA-02 public registration rejects unknown salons and unverified accounts', async () => {
  const unverified = await createIdentity('publicU', 'public-u@third-rem.test', null, false);
  const unknownUser = await createIdentity('publicX', 'public-x@third-rem.test', null, true);
  const unverifiedEnroll = await request('/api/enrollment/customer', {
    token: unverified.token,
    body: { publicSalonId: 'salon-a', name: 'Unverified' },
  });
  const unknown = await request('/api/enrollment/customer', {
    token: unknownUser.token,
    body: { publicSalonId: 'salon-missing', name: 'Unknown' },
  });
  const missingSalon = await request('/api/public/salons/salon-missing', { method: 'GET' });
  assert.equal(unverifiedEnroll.status, 403);
  assert.equal(unknown.status, 404);
  assert.equal(missingSalon.status, 404);
  assert.equal((await db.doc(`users/${unverified.uid}`).get()).exists, false);
  assert.equal((await db.doc(`users/${unknownUser.uid}`).get()).exists, false);
});

await check('TA-01 concurrent enrollment cannot overwrite salon membership', async () => {
  for (let i = 0; i < 8; i += 1) {
    const email = `race-${i}@third-rem.test`;
    const user = await createIdentity(`race${i}`, email, null, true);
    const linkA = `BK-RACEA${String(i).padStart(2, '0')}XX`;
    const linkB = `BK-RACEB${String(i).padStart(2, '0')}XX`;
    await db.doc(`salonEnrollmentLinks/${linkA}`).set({
      linkId: linkA, salonId: 'salon-a', type: 'booking', status: 'active',
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
    });
    await db.doc(`salonEnrollmentLinks/${linkB}`).set({
      linkId: linkB, salonId: 'salon-b', type: 'booking', status: 'active',
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
    });
    const [one, two] = await Promise.all([
      request('/api/enrollment/customer', { token: user.token, body: { enrollmentCode: linkA, name: `Race ${i}` } }),
      request('/api/enrollment/customer', { token: user.token, body: { enrollmentCode: linkB, name: `Race ${i}` } }),
    ]);
    const profile = (await db.doc(`users/${user.uid}`).get()).data();
    assert.equal(Boolean(profile), true);
    const created = [one, two].filter((result) => result.status === 200 && result.body.preserved !== true);
    assert.equal(created.length, 1, `expected one membership create, got ${JSON.stringify({ one: one.body, two: two.body, profile })}`);
    assert.equal(profile.salonId, created[0].body.salonId);
    const preserved = [one, two].find((result) => result.body.preserved === true);
    if (preserved) assert.equal(preserved.body.salonId, profile.salonId);
  }
});

await check('TA-01 existing membership survives concurrent public and privileged enrollment', async () => {
  const [one, two] = await Promise.all([
    request('/api/enrollment/customer', { token: identities.customerA.token, body: { publicSalonId: 'salon-b', name: 'Customer A' } }),
    request('/api/enrollment/customer', { token: identities.customerA.token, body: { enrollmentCode: 'BK-PRIV-B', name: 'Customer A' } }),
  ]);
  assert.equal(one.status, 200);
  assert.equal(two.status, 200);
  assert.equal((await db.doc(`users/${identities.customerA.uid}`).get()).data().salonId, 'salon-a');
});

await check('TA-03 redemption without an idempotency key is rejected', async () => {
  const response = await request('/api/gift-cards/redeem', {
    token: identities.stylistA.token,
    body: { cardId: 'gc-a', amount: 10 },
  });
  assert.equal(response.status, 400);
  assert.equal((await db.doc('giftCards/gc-a').get()).data().currentBalance, 100);
});

await check('TA-03 concurrent retries with the same key debit once', async () => {
  const body = { cardId: 'gc-a', amount: 10, idempotencyKey: 'redeem-concurrent-1' };
  const [one, two] = await Promise.all([
    request('/api/gift-cards/redeem', { token: identities.stylistA.token, body }),
    request('/api/gift-cards/redeem', { token: identities.stylistA.token, body }),
  ]);
  assert.equal(one.status, 200);
  assert.equal(two.status, 200);
  assert.equal((await db.doc('giftCards/gc-a').get()).data().currentBalance, 90);
});

await check('TA-03 conflicting reuse of an idempotency key is rejected', async () => {
  const conflict = await request('/api/gift-cards/redeem', {
    token: identities.stylistA.token,
    body: { cardId: 'gc-a', amount: 15, idempotencyKey: 'redeem-concurrent-1' },
  });
  assert.equal(conflict.status, 409);
  assert.equal((await db.doc('giftCards/gc-a').get()).data().currentBalance, 90);
});

await check('TA-03 delayed retry with the original key does not debit twice', async () => {
  const body = { cardId: 'gc-delay', amount: 12, idempotencyKey: 'redeem-delayed-1' };
  const first = await request('/api/gift-cards/redeem', { token: identities.ownerA.token, body });
  assert.equal(first.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 31000));
  const delayed = await request('/api/gift-cards/redeem', { token: identities.ownerA.token, body });
  assert.equal(delayed.status, 200);
  assert.equal(delayed.body.replayed, true);
  assert.equal((await db.doc('giftCards/gc-delay').get()).data().currentBalance, 88);
});

await check('production gift-card checkout remains disabled', async () => {
  const availability = await request('/api/gift-cards/availability', { method: 'GET' });
  const checkout = await request('/api/gift-cards/checkout', {
    token: identities.customerA.token,
    body: { amount: 50, recipientName: 'Pat', currency: 'USD' },
  });
  assert.equal(availability.body.purchaseEnabled, false);
  assert.equal(checkout.status, 503);
});

console.log(`RESULT  passed=${passed} failed=${failed}`);
if (failures.length) console.log(`FAILED_CASES  ${failures.join(' | ')}`);
server.close();
await deleteApp(admin);
if (failed) process.exit(1);
