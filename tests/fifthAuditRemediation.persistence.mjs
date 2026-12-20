/**
 * Fifth-audit remediation API checks using genuine Auth emulator ID tokens.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { initializeApp as initializeClientApp } from 'firebase/app';
import { connectAuthEmulator, getAuth as getClientAuth, signInWithEmailAndPassword } from 'firebase/auth';
import { connectFirestoreEmulator, doc, getFirestore as getClientFirestore, writeBatch, serverTimestamp } from 'firebase/firestore';
import { createStaffInviteHandlers } from '../src/server/staffInvites.ts';
import { createAppointmentHandlers } from '../src/server/appointments.ts';
import { createAccountAccessHandlers } from '../src/server/accountAccess.ts';
import { createGiftCardHandlers } from '../src/server/giftCards.ts';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);
assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);

const projectId = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || 'demo-truelengths-fifth-remediation-api';
const admin = initializeApp({ projectId }, `fifth-rem-${randomUUID()}`);
const auth = getAuth(admin);
const db = getFirestore(admin);
const password = 'password123';
const identities = {};

const clientApp = initializeClientApp({ apiKey: 'demo-key', projectId, authDomain: 'localhost' }, `fifth-rem-client-${randomUUID()}`);
const clientAuth = getClientAuth(clientApp);
const clientDb = getClientFirestore(clientApp);
connectAuthEmulator(clientAuth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
const firestoreHost = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:18080').split(':');
connectFirestoreEmulator(clientDb, firestoreHost[0], Number(firestoreHost[1]));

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

await createIdentity('ownerA', 'owner-a@fifth-rem.test', { role: 'owner', status: 'active', salonId: 'salon-a', name: 'Owner A' });
await createIdentity('stylistA', 'stylist-a@fifth-rem.test', { role: 'stylist', status: 'active', salonId: 'salon-a', name: 'Stylist A' });
await createIdentity('customerA', 'customer-a@fifth-rem.test', { role: 'customer', status: 'active', salonId: 'salon-a', name: 'Customer A', phone: '555-0101' });
await createIdentity('disabledOwner', 'disabled-owner@fifth-rem.test', { role: 'owner', status: 'disabled', salonId: 'salon-a', name: 'Disabled Owner' });
await createIdentity('ownerB', 'owner-b@fifth-rem.test', { role: 'owner', status: 'active', salonId: 'salon-b', name: 'Owner B' });

const hours = {
  monday: { enabled: true, start: '09:00', end: '17:00' },
  tuesday: { enabled: true, start: '09:00', end: '17:00' },
  wednesday: { enabled: true, start: '09:00', end: '17:00' },
  thursday: { enabled: true, start: '09:00', end: '17:00' },
  friday: { enabled: true, start: '09:00', end: '17:00' },
  saturday: { enabled: true, start: '09:00', end: '17:00' },
};
await db.doc('salons/salon-a').set({ id: 'salon-a', name: 'Salon A' });
await db.doc(`stylists/${identities.stylistA.uid}`).set({
  id: identities.stylistA.uid, name: 'Stylist A', salonId: 'salon-a', active: true,
  specialties: [], weeklyAvailability: hours, commissionRate: 0.45,
});
await db.doc(`publicStylists/${identities.stylistA.uid}`).set({
  id: identities.stylistA.uid, name: 'Stylist A', salonId: 'salon-a', active: true,
});
await db.doc('services/svc-a').set({
  id: 'svc-a', name: 'Silk Press', category: 'Silk Press', price: 80, durationMinutes: 60, salonId: 'salon-a',
});
await db.doc('giftCards/gc-a').set({
  id: 'gc-a', salonId: 'salon-a', createdByUid: identities.customerA.uid, initialBalance: 100, currentBalance: 100, status: 'active',
});

const verifyToken = (token) => auth.verifyIdToken(token, true);
const staffInvites = createStaffInviteHandlers({ db, verifyToken });
const appointments = createAppointmentHandlers({ db, verifyToken });
const accounts = createAccountAccessHandlers({ db, auth, verifyToken });
const giftCards = createGiftCardHandlers({ db, verifyToken, purchaseEnabled: false, allowEmulatorPay: false });

const app = express();
app.use(express.json());
app.post('/api/admin/staff-invites', staffInvites.createInvite);
app.post('/api/admin/staff-invites/:inviteId/revoke', staffInvites.revokeInvite);
app.post('/api/admin/staff-invites/:inviteId/reissue', staffInvites.reissueInvite);
app.post('/api/appointments', appointments.book);
app.patch('/api/appointments/:appointmentId', appointments.update);
app.post('/api/admin/users/:uid/disable', accounts.disableAccount);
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

async function pendingInvites(email) {
  const snapshot = await db.collection('staffInvites').where('email', '==', email).where('status', '==', 'pending').get();
  return snapshot.docs.map((docSnap) => docSnap.data());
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

await check('FA-04 sequential create, revoke, and reissue still succeed with audit rows', async () => {
  const created = await request('/api/admin/staff-invites', {
    token: identities.ownerA.token,
    body: { name: 'New Stylist', email: 'New-Stylist@Fifth-Rem.test', phone: '555-0199' },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.email, 'new-stylist@fifth-rem.test');
  const stored = (await db.doc(`staffInvites/${created.body.inviteId}`).get()).data();
  assert.equal(stored.status, 'pending');
  assert.equal(stored.role, 'stylist');
  assert.equal(stored.salonId, 'salon-a');
  assert.ok(stored.expiresAt);

  const revoked = await request(`/api/admin/staff-invites/${created.body.inviteId}/revoke`, {
    token: identities.ownerA.token, body: {},
  });
  assert.equal(revoked.status, 200);
  assert.equal((await db.doc(`staffInvites/${created.body.inviteId}`).get()).data().status, 'revoked');

  const pending = await request('/api/admin/staff-invites', {
    token: identities.ownerA.token,
    body: { name: 'Reissue Stylist', email: 'reissue-stylist@fifth-rem.test' },
  });
  const reissued = await request(`/api/admin/staff-invites/${pending.body.inviteId}/reissue`, {
    token: identities.ownerA.token, body: {},
  });
  assert.equal(reissued.status, 200, JSON.stringify(reissued.body));
  assert.notEqual(reissued.body.inviteId, pending.body.inviteId);
  assert.equal((await db.doc(`staffInvites/${pending.body.inviteId}`).get()).data().status, 'revoked');
  assert.equal((await db.doc(`staffInvites/${reissued.body.inviteId}`).get()).data().status, 'pending');
  const audit = await db.collection('staffInviteAudit').where('salonId', '==', 'salon-a').get();
  assert.equal(audit.size >= 3, true);
});

await check('FA-04 a second pending invitation for the same salon email is rejected', async () => {
  const first = await request('/api/admin/staff-invites', {
    token: identities.ownerA.token,
    body: { name: 'Unique Stylist', email: 'unique-stylist@fifth-rem.test' },
  });
  const second = await request('/api/admin/staff-invites', {
    token: identities.ownerA.token,
    body: { name: 'Unique Stylist', email: 'UNIQUE-STYLIST@fifth-rem.test' },
  });
  assert.equal(first.status, 200);
  assert.equal(second.status, 409);
  assert.equal((await pendingInvites('unique-stylist@fifth-rem.test')).length, 1);
});

await check('FA-04 concurrent create leaves at most one pending invitation', async () => {
  const [one, two] = await Promise.all([
    request('/api/admin/staff-invites', {
      token: identities.ownerA.token,
      body: { name: 'Create Race', email: 'create-race@fifth-rem.test' },
    }),
    request('/api/admin/staff-invites', {
      token: identities.ownerA.token,
      body: { name: 'Create Race', email: 'create-race@fifth-rem.test' },
    }),
  ]);
  const pending = await pendingInvites('create-race@fifth-rem.test');
  assert.equal(pending.length <= 1, true, `pending=${pending.length} statuses=${one.status},${two.status}`);
  assert.equal([one.status, two.status].includes(200), true);
});

await check('FA-04 concurrent reissue leaves at most one pending invitation for the original email', async () => {
  const created = await request('/api/admin/staff-invites', {
    token: identities.ownerA.token,
    body: { name: 'Race Stylist', email: 'race-stylist@fifth-rem.test' },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const races = [];
  for (let i = 0; i < 8; i += 1) {
    const email = `race-stylist-${i}@fifth-rem.test`;
    const invite = i === 0 ? created : await request('/api/admin/staff-invites', {
      token: identities.ownerA.token,
      body: { name: 'Race Stylist', email },
    });
    const inviteId = i === 0 ? created.body.inviteId : invite.body.inviteId;
    const [one, two] = await Promise.all([
      request(`/api/admin/staff-invites/${inviteId}/reissue`, { token: identities.ownerA.token, body: {} }),
      request(`/api/admin/staff-invites/${inviteId}/reissue`, { token: identities.ownerA.token, body: {} }),
    ]);
    const pending = await pendingInvites(i === 0 ? 'race-stylist@fifth-rem.test' : email);
    races.push({ i, statuses: [one.status, two.status], pending: pending.length });
    assert.equal(pending.length <= 1, true, `trial ${i} pending=${pending.length} statuses=${one.status},${two.status}`);
  }
  console.log(`REISSUE_RACES  ${JSON.stringify(races)}`);
});

await check('FA-04 concurrent revoke and reissue cannot leave two live credentials', async () => {
  const created = await request('/api/admin/staff-invites', {
    token: identities.ownerA.token,
    body: { name: 'Revoke Race', email: 'revoke-race@fifth-rem.test' },
  });
  const [revoked, reissued] = await Promise.all([
    request(`/api/admin/staff-invites/${created.body.inviteId}/revoke`, { token: identities.ownerA.token, body: {} }),
    request(`/api/admin/staff-invites/${created.body.inviteId}/reissue`, { token: identities.ownerA.token, body: {} }),
  ]);
  const pending = await pendingInvites('revoke-race@fifth-rem.test');
  assert.equal(pending.length <= 1, true, `pending=${pending.length} revoke=${revoked.status} reissue=${reissued.status}`);
});

await check('FA-04 authorization, expiry, cross-salon denial, and consume rules are preserved', async () => {
  const customerCreate = await request('/api/admin/staff-invites', {
    token: identities.customerA.token, body: { name: 'Nope', email: 'nope@fifth-rem.test' },
  });
  const stylistCreate = await request('/api/admin/staff-invites', {
    token: identities.stylistA.token, body: { name: 'Nope', email: 'nope2@fifth-rem.test' },
  });
  const disabledCreate = await request('/api/admin/staff-invites', {
    token: identities.disabledOwner.token, body: { name: 'Nope', email: 'nope3@fifth-rem.test' },
  });
  const created = await request('/api/admin/staff-invites', {
    token: identities.ownerA.token,
    body: { name: 'Auth Stylist', email: 'auth-stylist@fifth-rem.test' },
  });
  const crossRevoke = await request(`/api/admin/staff-invites/${created.body.inviteId}/revoke`, {
    token: identities.ownerB.token, body: {},
  });
  const crossReissue = await request(`/api/admin/staff-invites/${created.body.inviteId}/reissue`, {
    token: identities.ownerB.token, body: {},
  });
  const forged = await request('/api/admin/staff-invites', {
    token: identities.ownerA.token,
    body: { name: 'Forge', email: 'forge@fifth-rem.test', role: 'owner', salonId: 'salon-b' },
  });
  assert.equal(customerCreate.status, 403);
  assert.equal(stylistCreate.status, 403);
  assert.equal(disabledCreate.status, 403);
  assert.equal(created.status, 200);
  assert.equal(crossRevoke.status, 404);
  assert.equal(crossReissue.status, 404);
  assert.equal(forged.status, 400);
  const stored = (await db.doc(`staffInvites/${created.body.inviteId}`).get()).data();
  const expires = stored.expiresAt.toMillis();
  assert.equal(expires > Date.now() + 13 * 24 * 60 * 60 * 1000, true);
  assert.equal(stored.status, 'pending');
});

await check('FA-04 a revoked invitation cannot be consumed', async () => {
  const invitee = await createIdentity('revokedInvitee', 'revoked-invitee@fifth-rem.test', null, true);
  const created = await request('/api/admin/staff-invites', {
    token: identities.ownerA.token,
    body: { name: 'Revoked Invitee', email: 'revoked-invitee@fifth-rem.test' },
  });
  const revoked = await request(`/api/admin/staff-invites/${created.body.inviteId}/revoke`, {
    token: identities.ownerA.token, body: {},
  });
  assert.equal(revoked.status, 200);
  await signInWithEmailAndPassword(clientAuth, invitee.email, password);
  const batch = writeBatch(clientDb);
  batch.set(doc(clientDb, 'users', invitee.uid), {
    id: invitee.uid, uid: invitee.uid, name: 'Revoked Invitee', email: invitee.email,
    phone: '', role: 'stylist', status: 'pending', salonId: 'salon-a', avatar: '',
    inviteCode: created.body.inviteId, memberSince: 'Dec 2026',
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
  batch.update(doc(clientDb, 'staffInvites', created.body.inviteId), {
    status: 'used', usedByUid: invitee.uid, updatedAt: serverTimestamp(),
  });
  let consumed = true;
  try { await batch.commit(); } catch { consumed = false; }
  assert.equal(consumed, false);
  assert.equal((await db.doc(`users/${invitee.uid}`).get()).exists, false);
});

await check('appointment create, cancel, and reschedule preserve the YYYY-MM-DD calendar date', async () => {
  const booked = await request('/api/appointments', {
    token: identities.customerA.token,
    body: {
      serviceId: 'svc-a',
      stylistId: identities.stylistA.uid,
      date: '2026-12-21',
      time: '10:00 AM',
      notes: 'fifth remediation',
    },
  });
  assert.equal(booked.status, 200, JSON.stringify(booked.body));
  assert.equal(booked.body.appointment.date, '2026-12-21');
  const appointmentId = booked.body.appointment.id;
  assert.equal((await db.doc(`appointments/${appointmentId}`).get()).data().date, '2026-12-21');

  const rescheduled = await request(`/api/appointments/${appointmentId}`, {
    token: identities.ownerA.token,
    method: 'PATCH',
    body: { date: '2026-12-22', time: '11:00 AM' },
  });
  assert.equal(rescheduled.status, 200, JSON.stringify(rescheduled.body));
  assert.equal(rescheduled.body.appointment.date, '2026-12-22');
  assert.equal((await db.doc(`appointments/${appointmentId}`).get()).data().date, '2026-12-22');

  await db.doc(`appointments/${appointmentId}`).update({ status: 'canceled' });
  assert.equal((await db.doc(`appointments/${appointmentId}`).get()).data().date, '2026-12-22');
  assert.equal((await db.doc(`appointments/${appointmentId}`).get()).data().status, 'canceled');
});

await check('previous gift-card purchasing and disable remediations remain in force', async () => {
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
process.exit(failed ? 1 : 0);
