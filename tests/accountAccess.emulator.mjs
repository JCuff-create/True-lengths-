/**
 * Auth disable, refresh-token revocation, and cross-salon denial.
 * Requires loopback Auth and Firestore emulators and genuine Auth ID tokens.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { createAccountAccessHandlers, assertActiveSession } from '../src/server/accountAccess.ts';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);
assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);

const appAdmin = initializeApp({ projectId: 'demo-truelengths-auth' }, `auth-${randomUUID()}`);
const auth = getAuth(appAdmin);
const db = getFirestore(appAdmin);
const password = 'password123';

async function idToken(email) {
  const response = await fetch(
    `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    }
  );
  const payload = await response.json();
  if (!payload.idToken) throw new Error(`Unable to sign in ${email}`);
  return payload.idToken;
}

const ownerEmail = `owner-${randomUUID()}@example.com`;
const stylistEmail = `stylist-${randomUUID()}@example.com`;
const otherOwnerEmail = `owner-b-${randomUUID()}@example.com`;
const customerEmail = `customer-${randomUUID()}@example.com`;
const owner = await auth.createUser({ email: ownerEmail, password, emailVerified: true });
const stylist = await auth.createUser({ email: stylistEmail, password, emailVerified: true });
const otherOwner = await auth.createUser({ email: otherOwnerEmail, password, emailVerified: true });
const customer = await auth.createUser({ email: customerEmail, password, emailVerified: true });

await db.doc(`users/${owner.uid}`).set({ uid: owner.uid, role: 'owner', status: 'active', salonId: 'salon-a', name: 'Owner A' });
await db.doc(`users/${stylist.uid}`).set({ uid: stylist.uid, role: 'stylist', status: 'active', salonId: 'salon-a', name: 'Stylist A' });
await db.doc(`users/${otherOwner.uid}`).set({ uid: otherOwner.uid, role: 'owner', status: 'active', salonId: 'salon-b', name: 'Owner B' });
await db.doc(`users/${customer.uid}`).set({ uid: customer.uid, role: 'customer', status: 'active', salonId: 'salon-a', name: 'Customer A' });
await db.doc(`stylists/${stylist.uid}`).set({ id: stylist.uid, salonId: 'salon-a', active: true, name: 'Stylist A' });
await db.doc(`publicStylists/${stylist.uid}`).set({ id: stylist.uid, salonId: 'salon-a', active: true, name: 'Stylist A' });

const tokens = {
  [owner.uid]: await idToken(ownerEmail),
  [otherOwner.uid]: await idToken(otherOwnerEmail),
  [customer.uid]: await idToken(customerEmail),
};
const handlers = createAccountAccessHandlers({
  db,
  auth,
  verifyToken: (token) => auth.verifyIdToken(token, true),
});

const serverApp = express();
serverApp.use(express.json());
serverApp.post('/disable/:uid', handlers.disableAccount);
serverApp.post('/reactivate/:uid', handlers.reactivateAccount);
const server = serverApp.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function post(path, uid) {
  return fetch(base + path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokens[uid]}`, 'Content-Type': 'application/json' },
  });
}

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`not ok  ${name}`);
    console.error(error);
  }
}

try {
  await check('another salon owner cannot disable a stylist', async () => {
    const response = await post(`/disable/${stylist.uid}`, otherOwner.uid);
    assert.equal(response.status, 404);
    assert.equal((await auth.getUser(stylist.uid)).disabled, false);
  });

  await check('customers cannot disable accounts', async () => {
    const response = await post(`/disable/${stylist.uid}`, customer.uid);
    assert.equal(response.status, 403);
  });

  await check('owner disable turns off Auth, revokes tokens, and blocks the session', async () => {
    const before = await auth.getUser(stylist.uid);
    const response = await post(`/disable/${stylist.uid}`, owner.uid);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.authDisabled, true);
    assert.equal(payload.tokensRevoked, true);
    const after = await auth.getUser(stylist.uid);
    assert.equal(after.disabled, true);
    assert.ok((after.tokensValidAfterTime || 0) >= (before.tokensValidAfterTime || 0));
    assert.equal((await db.doc(`users/${stylist.uid}`).get()).data().status, 'disabled');
    assert.equal((await db.doc(`stylists/${stylist.uid}`).get()).data().active, false);
    assert.equal((await db.doc(`publicStylists/${stylist.uid}`).get()).data().active, false);
    const session = await assertActiveSession(db, auth, stylist.uid);
    assert.equal(session.ok, false);
  });

  await check('owner reactivate restores Auth and salon access', async () => {
    const response = await post(`/reactivate/${stylist.uid}`, owner.uid);
    assert.equal(response.status, 200);
    assert.equal((await auth.getUser(stylist.uid)).disabled, false);
    const session = await assertActiveSession(db, auth, stylist.uid);
    assert.equal(session.ok, true);
  });
} finally {
  server.close();
  await deleteApp(appAdmin);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
