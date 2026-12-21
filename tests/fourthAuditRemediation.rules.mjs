/**
 * Fourth-audit remediation Firestore rules checks. Loopback emulator only.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);

const PROJECT_ID = 'demo-truelengths-fourth-remediation-rules';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
const hostPort = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
const testEnv = await initializeTestEnvironment({
  projectId: PROJECT_ID,
  firestore: { rules, host: hostPort[0], port: Number(hostPort[1]) },
});

function authed(uid, extra = {}) {
  return testEnv.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true, ...extra }).firestore();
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

await testEnv.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();
  await setDoc(doc(db, 'users/owner-a'), {
    id: 'owner-a', uid: 'owner-a', role: 'owner', status: 'active', salonId: 'salon-a',
    name: 'Owner A', email: 'owner-a@example.com', phone: '', avatar: '', hairType: '', notes: '',
  });
  await setDoc(doc(db, 'users/customer-a'), {
    id: 'customer-a', uid: 'customer-a', role: 'customer', status: 'active', salonId: 'salon-a',
    name: 'Customer A', email: 'customer-a@example.com', phone: '', avatar: '', hairType: '', notes: '',
  });
  await setDoc(doc(db, 'users/disabled-a'), {
    id: 'disabled-a', uid: 'disabled-a', role: 'customer', status: 'disabled', salonId: 'salon-a',
    name: 'Disabled A', email: 'disabled-a@example.com', phone: '', avatar: '', hairType: '', notes: '',
  });
  await setDoc(doc(db, 'users/pending-a'), {
    id: 'pending-a', uid: 'pending-a', role: 'stylist', status: 'pending', salonId: 'salon-a',
    name: 'Pending A', email: 'pending-a@example.com', phone: '', avatar: '', hairType: '', notes: '',
  });
  await setDoc(doc(db, 'staffInvites/TL-STAFFA1'), {
    inviteId: 'TL-STAFFA1', salonId: 'salon-a', role: 'stylist', status: 'pending',
    email: 'invitee-a@example.com', name: 'Invitee A',
    expiresAt: new Date(Date.now() + 86400000),
  });
});

await check('FA-01 disabled account cannot update personal profile fields', async () => {
  await assertFails(updateDoc(doc(authed('disabled-a'), 'users/disabled-a'), {
    name: 'Still Disabled', notes: 'edited while disabled',
  }));
});

await check('FA-01 pending account cannot update personal profile fields', async () => {
  await assertFails(updateDoc(doc(authed('pending-a'), 'users/pending-a'), {
    name: 'Still Pending', notes: 'edited while pending',
  }));
});

await check('FA-01 active customer can still update personal profile fields', async () => {
  await assertSucceeds(updateDoc(doc(authed('customer-a'), 'users/customer-a'), { name: 'Customer A Updated' }));
});

await check('FA-01 disabled account still cannot change role or salon', async () => {
  await assertFails(updateDoc(doc(authed('disabled-a'), 'users/disabled-a'), { role: 'owner' }));
  await assertFails(updateDoc(doc(authed('disabled-a'), 'users/disabled-a'), { salonId: 'salon-b' }));
});

await check('FA-03 owner cannot rewrite staff invitation email, role, salon, or expiry from the client', async () => {
  const db = authed('owner-a');
  await assertFails(updateDoc(doc(db, 'staffInvites/TL-STAFFA1'), { email: 'attacker@example.com' }));
  await assertFails(updateDoc(doc(db, 'staffInvites/TL-STAFFA1'), { role: 'owner' }));
  await assertFails(updateDoc(doc(db, 'staffInvites/TL-STAFFA1'), { salonId: 'salon-b' }));
  await assertFails(updateDoc(doc(db, 'staffInvites/TL-STAFFA1'), { expiresAt: new Date(Date.now() + 86400000 * 365) }));
});

await check('FA-03 owner cannot create or revoke staff invitations from the client', async () => {
  const db = authed('owner-a');
  await assertFails(setDoc(doc(db, 'staffInvites/TL-CLIENTCREATE'), {
    inviteId: 'TL-CLIENTCREATE', salonId: 'salon-a', role: 'stylist', status: 'pending',
    email: 'new@example.com', expiresAt: new Date(Date.now() + 86400000),
  }));
  await assertFails(updateDoc(doc(db, 'staffInvites/TL-STAFFA1'), { status: 'revoked' }));
});

await check('FA-03 owner can still read same-salon staff invitations', async () => {
  await assertSucceeds(getDoc(doc(authed('owner-a'), 'staffInvites/TL-STAFFA1')));
});

console.log(`RESULT  passed=${passed} failed=${failed}`);
if (failures.length) console.log(`FAILED_CASES  ${failures.join(' | ')}`);
await testEnv.cleanup();
if (failed) process.exit(1);
