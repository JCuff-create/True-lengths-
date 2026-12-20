/**
 * Firestore rules regressions for appointment isolation, gift-card balances,
 * and fail-closed salon membership. Loopback emulator only.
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

assert.match(
  process.env.FIRESTORE_EMULATOR_HOST || '',
  /^(127\.0\.0\.1|localhost):\d+$/,
  'Independent remediation rules tests require a loopback Firestore emulator.'
);

const PROJECT_ID = 'demo-truelengths-remediation-rules';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
const testEnv = await initializeTestEnvironment({
  projectId: PROJECT_ID,
  firestore: { rules, host: '127.0.0.1', port: Number(process.env.FIRESTORE_EMULATOR_HOST.split(':')[1]) },
});

function authed(uid) {
  return testEnv.authenticatedContext(uid, { email: `${uid}@example.com` }).firestore();
}

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
    passed += 1;
  } catch (error) {
    console.error(`FAIL  ${name}`);
    console.error(`      ${error?.message || error}`);
    failed += 1;
  }
}

await testEnv.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();
  const users = [
    ['owner-a', 'owner', 'active', 'salon-a'],
    ['stylist-a', 'stylist', 'active', 'salon-a'],
    ['inactive-a', 'stylist', 'active', 'salon-a'],
    ['customer-a', 'customer', 'active', 'salon-a'],
    ['legacy-a', 'customer', 'active', null],
    ['owner-b', 'owner', 'active', 'salon-b'],
    ['stylist-b', 'stylist', 'active', 'salon-b'],
  ];
  for (const [uid, role, status, salonId] of users) {
    const profile = { uid, email: `${uid}@example.com`, name: uid, role, status };
    if (salonId) profile.salonId = salonId;
    await setDoc(doc(db, `users/${uid}`), profile);
  }
  await setDoc(doc(db, 'stylists/stylist-a'), { id: 'stylist-a', name: 'A', salonId: 'salon-a', active: true });
  await setDoc(doc(db, 'stylists/inactive-a'), { id: 'inactive-a', name: 'Inactive', salonId: 'salon-a', active: false });
  await setDoc(doc(db, 'stylists/stylist-b'), { id: 'stylist-b', name: 'B', salonId: 'salon-b', active: true });
  await setDoc(doc(db, 'publicStylists/stylist-a'), { id: 'stylist-a', name: 'A', salonId: 'salon-a', active: true });
  await setDoc(doc(db, 'publicStylists/inactive-a'), { id: 'inactive-a', name: 'Inactive', salonId: 'salon-a', active: false });
  await setDoc(doc(db, 'publicStylists/stylist-b'), { id: 'stylist-b', name: 'B', salonId: 'salon-b', active: true });
  await setDoc(doc(db, 'services/svc-a'), { id: 'svc-a', name: 'Silk Press', price: 75, salonId: 'salon-a', durationMinutes: 60 });
  await setDoc(doc(db, 'services/svc-legacy'), { id: 'svc-legacy', name: 'Legacy', price: 75 });
  await setDoc(doc(db, 'appointments/apt-legacy'), {
    id: 'apt-legacy',
    customerId: 'legacy-a',
    stylistId: 'stylist-a',
    serviceId: 'svc-legacy',
    status: 'upcoming',
    price: 75,
  });
  await setDoc(doc(db, 'giftCards/card-a'), {
    id: 'card-a',
    code: 'TL-REMEDIATE01',
    createdByUid: 'customer-a',
    salonId: 'salon-a',
    initialBalance: 100,
    currentBalance: 25,
  });
});

const booking = {
  customerId: 'customer-a',
  serviceId: 'svc-a',
  stylistId: 'stylist-a',
  salonId: 'salon-a',
  status: 'upcoming',
  date: '2026-12-21',
  time: '10:00 AM',
  price: 75,
};

await check('IA-03 customer booking a foreign-salon stylist is denied', async () => {
  await assertFails(setDoc(doc(authed('customer-a'), 'appointments/apt-foreign'), {
    ...booking,
    stylistId: 'stylist-b',
  }));
});

await check('IA-03 customer booking an inactive stylist is denied', async () => {
  await assertFails(setDoc(doc(authed('customer-a'), 'appointments/apt-inactive'), {
    ...booking,
    stylistId: 'inactive-a',
  }));
});

await check('IA-03 customer booking cannot attach unexpected privilege fields', async () => {
  await assertFails(setDoc(doc(authed('customer-a'), 'appointments/apt-extra'), {
    ...booking,
    role: 'owner',
    loyaltyPoints: 9999,
  }));
});

await check('IA-04 owner cannot restore a spent gift card balance', async () => {
  await assertFails(updateDoc(doc(authed('owner-a'), 'giftCards/card-a'), { currentBalance: 100 }));
});

await check('IA-04 owner cannot change a gift card balance from the client', async () => {
  await assertFails(updateDoc(doc(authed('owner-a'), 'giftCards/card-a'), { currentBalance: 0 }));
});

await check('IA-06 legacy customer without salonId cannot read an appointment through the default salon', async () => {
  await assertFails(getDoc(doc(authed('legacy-a'), 'appointments/apt-legacy')));
});

await check('IA-06 legacy customer without salonId cannot book into the default salon', async () => {
  await assertFails(setDoc(doc(authed('legacy-a'), 'appointments/apt-legacy-book'), {
    customerId: 'legacy-a',
    serviceId: 'svc-legacy',
    stylistId: 'stylist-a',
    salonId: 'truelengths-main',
    status: 'upcoming',
    date: '2026-12-21',
    time: '11:00 AM',
    price: 75,
  }));
});

await check('IA-01 stored avatar references cannot be foreign avatar API URLs', async () => {
  await assertFails(updateDoc(doc(authed('customer-a'), 'users/customer-a'), {
    avatar: 'https://attacker.example/api/avatars/customer-a',
  }));
});

await testEnv.cleanup();
console.log(`Independent remediation rules: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
