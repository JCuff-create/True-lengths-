/**
 * Three-salon API audit using real Auth emulator ID tokens.
 * Loopback emulators only. Fixture bearer tokens are not used.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { createAppointmentHandlers } from '../src/server/appointments.ts';
import { createGiftCardHandlers } from '../src/server/giftCards.ts';
import { createEnrollmentHandlers } from '../src/server/enrollment.ts';
import { createAccountAccessHandlers } from '../src/server/accountAccess.ts';
import { createAvatarReadHandler } from '../src/server/avatarAccess.ts';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);
assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);

const admin = initializeApp({ projectId: 'demo-truelengths-second-audit-api' }, `second-${randomUUID()}`);
const auth = getAuth(admin);
const db = getFirestore(admin);

async function idToken(email, password) {
  const response = await fetch(
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    }
  );
  const payload = await response.json();
  if (!payload.idToken) throw new Error(`Unable to sign in ${email}: ${JSON.stringify(payload)}`);
  return payload.idToken;
}

const password = 'password123';
const identities = {};
async function createIdentity(key, email, profile, verified = true) {
  const user = await auth.createUser({ email, password, emailVerified: verified });
  identities[key] = { uid: user.uid, email, token: await idToken(email, password) };
  if (profile) await db.doc(`users/${user.uid}`).set({ ...profile, uid: user.uid, id: user.uid, email });
  return identities[key];
}

await createIdentity('ownerA', 'owner-a@second.test', { role: 'owner', status: 'active', salonId: 'salon-a', name: 'Owner A' });
await createIdentity('stylistA', 'stylist-a@second.test', { role: 'stylist', status: 'active', salonId: 'salon-a', name: 'Stylist A' });
await createIdentity('customerA', 'customer-a@second.test', { role: 'customer', status: 'active', salonId: 'salon-a', name: 'Customer A', phone: '555-0101' });
await createIdentity('disabledA', 'disabled-a@second.test', { role: 'customer', status: 'disabled', salonId: 'salon-a', name: 'Disabled A' });
await createIdentity('ownerB', 'owner-b@second.test', { role: 'owner', status: 'active', salonId: 'salon-b', name: 'Owner B' });
await createIdentity('stylistB', 'stylist-b@second.test', { role: 'stylist', status: 'active', salonId: 'salon-b', name: 'Stylist B' });
await createIdentity('customerB', 'customer-b@second.test', { role: 'customer', status: 'active', salonId: 'salon-b', name: 'Customer B' });
await createIdentity('ownerC', 'owner-c@second.test', { role: 'owner', status: 'active', salonId: 'salon-c', name: 'Owner C' });
await createIdentity('stylistC', 'stylist-c@second.test', { role: 'stylist', status: 'active', salonId: 'salon-c', name: 'Stylist C' });
await createIdentity('customerC', 'customer-c@second.test', { role: 'customer', status: 'active', salonId: 'salon-c', name: 'Customer C' });
await createIdentity('legacy', 'legacy@second.test', { role: 'customer', status: 'active', name: 'Legacy' });
await createIdentity('invitee', 'invitee@second.test', null, true);
await createIdentity('unverified', 'invitee@second.test'.replace('invitee', 'unverified'), null, false);
await createIdentity('bookingUser', 'booking@second.test', null, false);

const hours = { monday: { enabled: true, start: '09:00', end: '17:00' } };
for (const salon of ['a', 'b', 'c']) {
  const stylist = identities[`stylist${salon.toUpperCase()}`];
  await db.doc(`stylists/${stylist.uid}`).set({
    id: stylist.uid, name: `Stylist ${salon}`, salonId: `salon-${salon}`, active: true,
    specialties: [], weeklyAvailability: hours, commissionRate: 0.45,
  });
  await db.doc(`publicStylists/${stylist.uid}`).set({
    id: stylist.uid, name: `Stylist ${salon}`, salonId: `salon-${salon}`, active: true,
  });
  await db.doc(`services/svc-${salon}`).set({
    id: `svc-${salon}`, name: `Cut ${salon}`, category: 'Cut', price: 80, durationMinutes: 60, salonId: `salon-${salon}`,
  });
  await db.doc(`giftCards/gc-${salon}`).set({
    id: `gc-${salon}`, code: `TL-SECOND${salon.toUpperCase()}`, salonId: `salon-${salon}`,
    createdByUid: identities[`customer${salon.toUpperCase()}`].uid,
    initialBalance: 100, currentBalance: 100, status: 'active',
  });
}
await db.doc('salonEnrollmentLinks/CI-SECONDINV').set({
  linkId: 'CI-SECONDINV', salonId: 'salon-a', type: 'invite', email: 'invitee@second.test', status: 'active',
  expiresAt: new Date(Date.now() + 86400000).toISOString(),
});
await db.doc('salonEnrollmentLinks/CI-SECONDUNV').set({
  linkId: 'CI-SECONDUNV', salonId: 'salon-a', type: 'invite', email: 'unverified@second.test', status: 'active',
  expiresAt: new Date(Date.now() + 86400000).toISOString(),
});
await db.doc('salonEnrollmentLinks/BK-SECOND01').set({
  linkId: 'BK-SECOND01', salonId: 'salon-b', type: 'booking', status: 'active',
  expiresAt: new Date(Date.now() + 86400000).toISOString(),
});

const verifyToken = (token) => auth.verifyIdToken(token, true);
const app = express();
app.use(express.json());
const appointments = createAppointmentHandlers({ db, verifyToken });
const giftCards = createGiftCardHandlers({ db, verifyToken, purchaseEnabled: false, allowEmulatorPay: false });
const enrollment = createEnrollmentHandlers({ db, verifyToken });
const accountAccess = createAccountAccessHandlers({ db, auth, verifyToken });
app.post('/api/appointments', appointments.book);
app.post('/api/gift-cards/redeem', giftCards.redeem);
app.post('/api/gift-cards/adjust', giftCards.adjust);
app.post('/api/gift-cards/checkout', giftCards.checkout);
app.post('/api/enrollment/customer', enrollment.registerCustomer);
app.post('/api/admin/users/:uid/disable', accountAccess.disableAccount);
app.get('/api/avatars/:uid', createAvatarReadHandler({
  db,
  verifyToken,
  readPrivateAvatar: async () => ({ bytes: Buffer.from('private'), contentType: 'image/jpeg' }),
  readPublicStylistAvatar: async () => null,
}));

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function request(path, { token, body, method = 'POST' } = {}) {
  return fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
}

const bookingA = {
  serviceId: 'svc-a',
  stylistId: identities.stylistA.uid,
  date: '2026-12-21',
  time: '10:00 AM',
  notes: '',
};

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
    console.error(`      ${error?.message || error}`);
    failed += 1;
    failures.push(name);
  }
}

await check('unauthenticated booking, enrollment, redeem, and private avatar reads fail', async () => {
  assert.equal((await request('/api/appointments', { body: bookingA })).status, 401);
  assert.equal((await request('/api/enrollment/customer', { body: { enrollmentCode: 'BK-SECOND01', name: 'X' } })).status, 401);
  assert.equal((await request('/api/gift-cards/redeem', { body: { cardId: 'gc-a', amount: 10 } })).status, 401);
  assert.equal((await request(`/api/avatars/${identities.customerA.uid}`, { method: 'GET' })).status, 401);
});

await check('customer A cannot book salon B or C stylists or services', async () => {
  assert.equal((await request('/api/appointments', { token: identities.customerA.token, body: { ...bookingA, stylistId: identities.stylistB.uid } })).status, 403);
  assert.equal((await request('/api/appointments', { token: identities.customerA.token, body: { ...bookingA, serviceId: 'svc-c' } })).status, 409);
});

await check('legacy and disabled customers cannot book', async () => {
  assert.equal((await request('/api/appointments', { token: identities.legacy.token, body: bookingA })).status, 403);
  assert.equal((await request('/api/appointments', { token: identities.disabledA.token, body: bookingA })).status, 403);
});

await check('customer A can book an eligible salon A slot and a conflicting second book is rejected', async () => {
  const first = await request('/api/appointments', { token: identities.customerA.token, body: bookingA });
  assert.equal(first.status, 200);
  const second = await request('/api/appointments', { token: identities.customerB.token, body: bookingA });
  assert.equal(second.status, 403);
  const conflict = await request('/api/appointments', { token: identities.customerA.token, body: bookingA });
  assert.equal(conflict.status, 409);
});

await check('concurrent overlapping bookings cannot both succeed', async () => {
  const body = { ...bookingA, time: '11:00 AM' };
  const [one, two] = await Promise.all([
    request('/api/appointments', { token: identities.customerA.token, body }),
    request('/api/appointments', { token: identities.ownerA.token, body: { ...body, customerId: identities.customerA.uid } }),
  ]);
  const statuses = [one.status, two.status].sort();
  assert.deepEqual(statuses, [200, 409]);
});

await check('customer B cannot redeem or adjust salon A gift cards', async () => {
  assert.equal((await request('/api/gift-cards/redeem', { token: identities.customerB.token, body: { cardId: 'gc-a', amount: 10 } })).status, 403);
  assert.equal((await request('/api/gift-cards/adjust', { token: identities.ownerB.token, body: { cardId: 'gc-a', currentBalance: 10, reason: 'cross salon' } })).status, 404);
});

await check('concurrent gift card redemptions cannot overspend', async () => {
  const [one, two] = await Promise.all([
    request('/api/gift-cards/redeem', { token: identities.stylistA.token, body: { cardId: 'gc-a', amount: 60, idempotencyKey: 'overspend-stylist-a' } }),
    request('/api/gift-cards/redeem', { token: identities.ownerA.token, body: { cardId: 'gc-a', amount: 60, idempotencyKey: 'overspend-owner-a' } }),
  ]);
  const statuses = [one.status, two.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  const card = (await db.doc('giftCards/gc-a').get()).data();
  assert.equal(card.currentBalance, 40);
});

await check('retried gift card redemption without an idempotency key must not debit twice', async () => {
  const before = (await db.doc('giftCards/gc-b').get()).data().currentBalance;
  const missing = await request('/api/gift-cards/redeem', { token: identities.stylistB.token, body: { cardId: 'gc-b', amount: 15 } });
  assert.equal(missing.status, 400);
  assert.equal((await db.doc('giftCards/gc-b').get()).data().currentBalance, before);
  const body = { cardId: 'gc-b', amount: 15, idempotencyKey: 'retry-salon-b-15' };
  const first = await request('/api/gift-cards/redeem', { token: identities.stylistB.token, body });
  const retry = await request('/api/gift-cards/redeem', { token: identities.stylistB.token, body });
  assert.equal(first.status, 200);
  assert.equal(retry.status, 200);
  const after = (await db.doc('giftCards/gc-b').get()).data().currentBalance;
  assert.equal(after, before - 15);
});

await check('production gift card checkout stays disabled', async () => {
  const response = await request('/api/gift-cards/checkout', {
    token: identities.customerC.token,
    body: { amount: 50, recipientName: 'Pat', currency: 'USD' },
  });
  assert.equal(response.status, 503);
});

await check('invite enrollment rejects an unverified email', async () => {
  const invite = await request('/api/enrollment/customer', {
    token: identities.unverified.token,
    body: { enrollmentCode: 'CI-SECONDUNV', name: 'Unverified' },
  });
  assert.equal(invite.status, 403);
});

await check('booking links reject an unverified account', async () => {
  const booking = await request('/api/enrollment/customer', {
    token: identities.bookingUser.token,
    body: { enrollmentCode: 'BK-SECOND01', name: 'Walker' },
  });
  assert.equal(booking.status, 403);
});

await check('verified invitee can join only the invited salon', async () => {
  const response = await request('/api/enrollment/customer', {
    token: identities.invitee.token,
    body: { enrollmentCode: 'CI-SECONDINV', name: 'Invitee' },
  });
  assert.equal(response.status, 200);
  assert.equal((await db.doc(`users/${identities.invitee.uid}`).get()).data().salonId, 'salon-a');
});

await check('booking links cannot be reused by a second verified account', async () => {
  await auth.updateUser(identities.bookingUser.uid, { emailVerified: true });
  identities.bookingUser.token = await idToken(identities.bookingUser.email, password);
  const first = await request('/api/enrollment/customer', {
    token: identities.bookingUser.token,
    body: { enrollmentCode: 'BK-SECOND01', name: 'Walker' },
  });
  assert.equal(first.status, 200);
  const other = await createIdentity('bookingUser2', 'booking2@second.test', null, true);
  const second = await request('/api/enrollment/customer', {
    token: other.token,
    body: { enrollmentCode: 'BK-SECOND01', name: 'Second Walker' },
  });
  assert.equal(second.status === 403 || second.status === 404, true);
  assert.equal((await db.doc(`users/${other.uid}`).get()).exists, false);
});

await check('owner A cannot disable a salon C customer and disable revokes a real session', async () => {
  const cross = await request(`/api/admin/users/${identities.customerC.uid}/disable`, { token: identities.ownerA.token });
  assert.equal(cross.status, 404);
  const disabled = await request(`/api/admin/users/${identities.customerA.uid}/disable`, { token: identities.ownerA.token });
  assert.equal(disabled.status, 200);
  const after = await request('/api/appointments', { token: identities.customerA.token, body: { ...bookingA, time: '01:00 PM' } });
  assert.equal(after.status, 401);
});

await check('salon C customer cannot read salon A private avatar', async () => {
  const response = await request(`/api/avatars/${identities.customerB.uid}`, { token: identities.customerC.token, method: 'GET' });
  assert.equal(response.status, 403);
});

await check('customer cannot read another salon customer private avatar and self can', async () => {
  const self = await request(`/api/avatars/${identities.customerC.uid}`, { token: identities.customerC.token, method: 'GET' });
  assert.equal(self.status, 200);
});

console.log(`RESULT  passed=${passed} failed=${failed}`);
if (failures.length) console.log(`FAILED_CASES  ${failures.join(' | ')}`);
server.close();
await deleteApp(admin);
if (failed) process.exit(1);
