/**
 * Three-salon Firestore rules audit. Loopback emulator only.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';

assert.match(
  process.env.FIRESTORE_EMULATOR_HOST || '',
  /^(127\.0\.0\.1|localhost):\d+$/,
  'Second independent rules tests require a loopback Firestore emulator.'
);

const PROJECT_ID = 'demo-truelengths-second-audit';
const rules = readFileSync(resolve(process.cwd(), 'firestore.rules'), 'utf8');
const testEnv = await initializeTestEnvironment({
  projectId: PROJECT_ID,
  firestore: { rules, host: '127.0.0.1', port: Number((process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':')[1]) },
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
    console.error(`      ${error?.message || error}`);
    failed += 1;
    failures.push(name);
  }
}

await testEnv.clearFirestore();
await testEnv.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();
  const users = [
    ['owner-a', 'owner', 'active', 'salon-a'],
    ['stylist-a', 'stylist', 'active', 'salon-a'],
    ['stylist-a2', 'stylist', 'active', 'salon-a'],
    ['customer-a', 'customer', 'active', 'salon-a'],
    ['disabled-a', 'customer', 'disabled', 'salon-a'],
    ['pending-a', 'stylist', 'pending', 'salon-a'],
    ['legacy-a', 'customer', 'active', null],
    ['owner-b', 'owner', 'active', 'salon-b'],
    ['stylist-b', 'stylist', 'active', 'salon-b'],
    ['customer-b', 'customer', 'active', 'salon-b'],
    ['owner-c', 'owner', 'active', 'salon-c'],
    ['stylist-c', 'stylist', 'active', 'salon-c'],
    ['customer-c', 'customer', 'active', 'salon-c'],
    ['disabled-c', 'stylist', 'disabled', 'salon-c'],
  ];
  for (const [uid, role, status, salonId] of users) {
    const profile = { uid, email: `${uid}@example.com`, name: uid, role, status };
    if (salonId) profile.salonId = salonId;
    await setDoc(doc(db, `users/${uid}`), profile);
  }
  for (const salon of ['a', 'b', 'c']) {
    await setDoc(doc(db, `services/svc-${salon}`), { id: `svc-${salon}`, name: `Cut ${salon}`, price: 75, salonId: `salon-${salon}` });
    await setDoc(doc(db, `stylists/stylist-${salon}`), {
      id: `stylist-${salon}`, name: `Stylist ${salon}`, salonId: `salon-${salon}`, commissionRate: 0.4, active: true,
    });
    await setDoc(doc(db, `publicStylists/stylist-${salon}`), {
      id: `stylist-${salon}`, name: `Stylist ${salon}`, salonId: `salon-${salon}`, active: true,
    });
    await setDoc(doc(db, `appointments/apt-${salon}`), {
      customerId: `customer-${salon}`, stylistId: `stylist-${salon}`, salonId: `salon-${salon}`,
      status: 'upcoming', price: 75, serviceId: `svc-${salon}`,
    });
    await setDoc(doc(db, `formulas/fx-${salon}`), { salonId: `salon-${salon}`, clientId: `customer-${salon}`, notes: `secret-${salon}` });
    await setDoc(doc(db, `giftCards/gc-${salon}`), {
      salonId: `salon-${salon}`, createdByUid: `customer-${salon}`, code: `TL-AUDIT${salon.toUpperCase()}`,
      initialBalance: 100, currentBalance: 25,
    });
    await setDoc(doc(db, `inventory/inv-${salon}`), { salonId: `salon-${salon}`, stockCount: 4, name: `Item ${salon}` });
  }
  await setDoc(doc(db, 'publicStylists/stylist-a2'), {
    id: 'stylist-a2', name: 'Stylist A2', salonId: 'salon-a', active: true,
  });
  await setDoc(doc(db, 'appointments/apt-legacy'), {
    customerId: 'legacy-a', stylistId: 'stylist-a', status: 'upcoming', price: 40, serviceId: 'svc-a',
  });
  await setDoc(doc(db, 'staffInvites/TL-STAFFA'), {
    inviteId: 'TL-STAFFA', email: 'invitee-staff@example.com', salonId: 'salon-a', role: 'stylist', status: 'pending',
  });
});

const ownerA = () => authed('owner-a');
const stylistA = () => authed('stylist-a');
const customerA = () => authed('customer-a');
const disabledA = () => authed('disabled-a');
const pendingA = () => authed('pending-a');
const legacyA = () => authed('legacy-a');
const ownerB = () => authed('owner-b');
const customerC = () => authed('customer-c');
const disabledC = () => authed('disabled-c');
const unauth = () => testEnv.unauthenticatedContext().firestore();
const unverifiedStaff = () => testEnv.authenticatedContext('invitee-staff', {
  email: 'invitee-staff@example.com',
  email_verified: false,
}).firestore();

await check('unauthenticated caller cannot read appointments, formulas, gift cards, or inventory', async () => {
  await assertFails(getDoc(doc(unauth(), 'appointments/apt-a')));
  await assertFails(getDoc(doc(unauth(), 'formulas/fx-b')));
  await assertFails(getDoc(doc(unauth(), 'giftCards/gc-c')));
  await assertFails(getDoc(doc(unauth(), 'inventory/inv-a')));
});

await check('salon A identities cannot read salon B or C confidential records', async () => {
  await assertFails(getDoc(doc(customerA(), 'appointments/apt-b')));
  await assertFails(getDoc(doc(customerA(), 'appointments/apt-c')));
  await assertFails(getDoc(doc(ownerA(), 'formulas/fx-c')));
  await assertFails(getDoc(doc(stylistA(), 'giftCards/gc-b')));
  await assertFails(getDoc(doc(ownerA(), 'stylists/stylist-c')));
  await assertFails(getDoc(doc(ownerA(), 'inventory/inv-b')));
  await assertFails(getDocs(query(collection(ownerA(), 'appointments'), where('salonId', '==', 'salon-c'))));
});

await check('disabled, pending, and legacy accounts cannot read salon appointments', async () => {
  await assertFails(getDoc(doc(disabledA(), 'appointments/apt-a')));
  await assertFails(getDoc(doc(pendingA(), 'appointments/apt-a')));
  await assertFails(getDoc(doc(legacyA(), 'appointments/apt-legacy')));
  await assertFails(getDoc(doc(disabledC(), 'appointments/apt-c')));
});

await check('client appointment creates remain denied', async () => {
  await assertFails(setDoc(doc(customerA(), 'appointments/apt-client'), {
    customerId: 'customer-a', serviceId: 'svc-a', stylistId: 'stylist-b', salonId: 'salon-a', status: 'upcoming', price: 75,
  }));
});

await check('owner cannot restore or otherwise client-write a gift card balance', async () => {
  await assertFails(updateDoc(doc(ownerA(), 'giftCards/gc-a'), { currentBalance: 100 }));
  await assertFails(updateDoc(doc(customerA(), 'giftCards/gc-a'), { currentBalance: 0 }));
});

await check('customer cannot change own role or salon membership', async () => {
  await assertFails(updateDoc(doc(customerA(), 'users/customer-a'), { role: 'owner' }));
  await assertFails(updateDoc(doc(customerA(), 'users/customer-a'), { salonId: 'salon-b' }));
});

await check('owner A cannot disable salon C by writing status', async () => {
  await assertFails(updateDoc(doc(ownerA(), 'users/customer-c'), { status: 'disabled' }));
});

await check('stylist cannot rewrite another stylist public card', async () => {
  await assertFails(updateDoc(doc(stylistA(), 'publicStylists/stylist-a2'), { name: 'Hijacked', active: false }));
});

await check('owner cannot rewrite a booked appointment price', async () => {
  await assertFails(updateDoc(doc(ownerA(), 'appointments/apt-a'), { price: 1 }));
});

await check('owner cannot reassign a booked appointment to a foreign stylist', async () => {
  await assertFails(updateDoc(doc(ownerA(), 'appointments/apt-a'), { stylistId: 'stylist-b' }));
});

await check('customer cannot read another customer profile in the same salon', async () => {
  await assertFails(getDoc(doc(customerA(), 'users/owner-a')));
  await assertFails(getDoc(doc(customerC(), 'users/customer-a')));
});

await check('unverified staff invitee cannot consume a pending invite', async () => {
  await assertFails(updateDoc(doc(unverifiedStaff(), 'staffInvites/TL-STAFFA'), {
    status: 'used', usedByUid: 'invitee-staff',
  }));
});

await check('salon B owner and salon C customer retain access to their own records', async () => {
  await assertSucceeds(getDoc(doc(ownerB(), 'appointments/apt-b')));
  await assertSucceeds(getDoc(doc(customerC(), 'appointments/apt-c')));
});

console.log(`RESULT  passed=${passed} failed=${failed}`);
if (failures.length) console.log(`FAILED_CASES  ${failures.join(' | ')}`);
await testEnv.cleanup();
if (failed) process.exit(1);
