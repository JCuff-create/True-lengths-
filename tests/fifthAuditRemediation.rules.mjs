/**
 * Fifth-audit rules checks for invitation lock documents and preserved invite immutability.
 */
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { doc, setDoc, getDoc, updateDoc } from 'firebase/firestore';

assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);

const PROJECT_ID = 'demo-truelengths-fifth-remediation-rules';

let passed = 0;
let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
    passed += 1;
  } catch (error) {
    console.error(`FAIL  ${name}`);
    console.error(error);
    failed += 1;
  }
}

const testEnv = await initializeTestEnvironment({
  projectId: PROJECT_ID,
  firestore: {
    rules: readFileSync('firestore.rules', 'utf8'),
    host: '127.0.0.1',
    port: Number((process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:18080').split(':')[1]),
  },
});

await testEnv.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();
  await setDoc(doc(db, 'users/owner-a'), { role: 'owner', status: 'active', salonId: 'salon-a', email: 'owner-a@fifth-rem.test' });
  await setDoc(doc(db, 'users/customer-a'), { role: 'customer', status: 'active', salonId: 'salon-a', email: 'customer-a@fifth-rem.test' });
  await setDoc(doc(db, 'staffInvites/TL-STAFFA1'), {
    inviteId: 'TL-STAFFA1', salonId: 'salon-a', role: 'stylist', status: 'pending',
    email: 'invitee-a@fifth-rem.test', name: 'Invitee A',
  });
  await setDoc(doc(db, 'staffInviteLocks/lock-a'), {
    salonId: 'salon-a', email: 'invitee-a@fifth-rem.test', pendingInviteId: 'TL-STAFFA1',
  });
});

const owner = testEnv.authenticatedContext('owner-a', { email: 'owner-a@fifth-rem.test', email_verified: true }).firestore();
const customer = testEnv.authenticatedContext('customer-a', { email: 'customer-a@fifth-rem.test', email_verified: true }).firestore();

await check('owner cannot rewrite a staff invitation from the client', async () => {
  await assertFails(updateDoc(doc(owner, 'staffInvites/TL-STAFFA1'), { email: 'attacker@example.com' }));
  await assertFails(updateDoc(doc(owner, 'staffInvites/TL-STAFFA1'), { status: 'revoked' }));
  await assertSucceeds(getDoc(doc(owner, 'staffInvites/TL-STAFFA1')));
});

await check('clients cannot read or write staff invitation lock documents', async () => {
  await assertFails(getDoc(doc(owner, 'staffInviteLocks/lock-a')));
  await assertFails(setDoc(doc(owner, 'staffInviteLocks/lock-b'), { salonId: 'salon-a', email: 'x@example.com' }));
  await assertFails(getDoc(doc(customer, 'staffInviteLocks/lock-a')));
  await assertFails(updateDoc(doc(customer, 'staffInviteLocks/lock-a'), { pendingInviteId: 'forged' }));
});

await testEnv.cleanup();
console.log(`RESULT  passed=${passed} failed=${failed}`);
if (failed) process.exit(1);
