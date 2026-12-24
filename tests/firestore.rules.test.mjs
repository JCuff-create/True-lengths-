/**
 * Firestore security rules unit tests (Firebase Emulator).
 * Covers logged-out, customer, pending stylist, active stylist, active owner,
 * self-promotion, cross-customer access, unauthorized owner create, unknown collections.
 * Run: npm run test:rules
 */
import { runInventoryChecks } from './inventory.persistence.mjs';
import { runMarketingChecks } from './marketing.persistence.mjs';
import { runAiSecurityChecks } from './aiSecurity.persistence.mjs';
import { runLoyaltyChecks } from './loyalty.persistence.mjs';
import { runNotificationChecks } from './notifications.persistence.mjs';
import { runCommercialSecurityChecks } from './commercialSecurity.persistence.mjs';
import { runLaunchBlockerChecks } from './launchBlockers.persistence.mjs';
import { runIndependentRemediationChecks } from './independentRemediation.persistence.mjs';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import assert from 'node:assert/strict';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  Timestamp,
} from 'firebase/firestore';

const PROJECT_ID = 'demo-truelengths-rules';
const RULES_PATH = resolve(process.cwd(), 'firestore.rules');

// This suite creates Admin SDK clients in its persistence checks. Refuse to
// start unless Firebase CLI has pointed those clients at a local emulator.
assert.match(
  process.env.FIRESTORE_EMULATOR_HOST || '',
  /^(127\.0\.0\.1|localhost):\d+$/,
  'Firestore rules tests require a loopback Firestore emulator; refusing to run otherwise.'
);

let testEnv;

async function seed() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, 'users/owner1'), {
      uid: 'owner1',
      email: 'truelengths@comcast.net',
      name: 'Owner',
      role: 'owner',
      status: 'active',
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'users/stylist1'), {
      uid: 'stylist1',
      email: 'stylist@example.com',
      name: 'Stylist',
      role: 'stylist',
      status: 'active',
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'users/pending1'), {
      uid: 'pending1',
      email: 'pending@example.com',
      name: 'Pending Stylist',
      role: 'stylist',
      status: 'pending',
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'users/removable1'), {
      uid: 'removable1',
      email: 'remove@example.com',
      name: 'Removable Stylist',
      role: 'stylist',
      status: 'active',
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'users/customer1'), {
      uid: 'customer1',
      email: 'customer@example.com',
      name: 'Customer One',
      role: 'customer',
      status: 'active',
      salonId: 'truelengths-main',
      loyaltyPoints: 10,
    });
    await setDoc(doc(db, 'users/customer2'), {
      uid: 'customer2',
      email: 'customer2@example.com',
      name: 'Customer Two',
      role: 'customer',
      status: 'active',
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'services/svc1'), {
      id: 'svc1',
      name: 'Silk Press',
      price: 75,
      durationMinutes: 60,
      category: 'Silk Press',
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'gallery/g1'), {
      id: 'g1',
      title: 'Look',
      afterUrl: 'https://example.com/a.jpg',
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'stylists/stylist1'), {
      id: 'stylist1',
      name: 'Stylist',
      commissionRate: 0.5,
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'stylists/removable1'), {
      id: 'removable1',
      name: 'Removable Stylist',
      commissionRate: 0.5,
      active: true,
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'publicStylists/stylist1'), {
      id: 'stylist1',
      name: 'Stylist',
      roleTitle: 'Stylist',
      bio: '',
      avatar: '',
      rating: 5,
      totalReviews: 0,
      specialties: [],
      active: true,
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'loyaltyRewards/r1'), {
      id: 'r1',
      title: 'Reward',
      pointsRequired: 100,
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'salons/truelengths-main'), {
      id: 'truelengths-main',
      name: 'True Lengths',
    });
    await setDoc(doc(db, 'appointments/apt1'), {
      id: 'apt1',
      customerId: 'customer1',
      customerName: 'Customer One',
      serviceId: 'svc1',
      stylistId: 'stylist1',
      status: 'upcoming',
      date: '2026-09-10',
      time: '10:00 AM',
      price: 75,
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'appointments/apt2'), {
      id: 'apt2',
      customerId: 'customer2',
      customerName: 'Customer Two',
      serviceId: 'svc1',
      stylistId: 'stylist1',
      status: 'upcoming',
      date: '2026-09-10',
      time: '11:00 AM',
      price: 75,
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'inventory/inv1'), {
      id: 'inv1',
      name: 'Serum',
      stockCount: 4,
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'formulas/f1'), {
      id: 'f1',
      clientId: 'customer1',
      clientName: 'Customer One',
      stylistName: 'Stylist',
      serviceName: 'Color',
      date: '2026-09-01',
      salonId: 'truelengths-main',
    });
    await setDoc(doc(db, 'staffInvites/invA'), {
      inviteId: 'invA',
      email: 'invited@example.com',
      name: 'Invited Stylist',
      salonId: 'truelengths-main',
      role: 'stylist',
      status: 'pending',
      expiresAt: Timestamp.fromDate(new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)),
    });
    await setDoc(doc(db, 'notifications/n1'), {
      id: 'n1',
      title: 'Hello',
      targetRole: 'customer',
      message: 'hi',
    });
    await setDoc(doc(db, 'giftCards/gc1'), {
      id: 'gc1',
      code: 'TL-1111',
      createdByUid: 'customer1',
      currentBalance: 50,
      salonId: 'truelengths-main',
    });
  });
}

function authedDb(uid, email) {
  return testEnv.authenticatedContext(uid, {
    email: email || `${uid}@example.com`,
    email_verified: true,
  }).firestore();
}

function unauthDb() {
  return testEnv.unauthenticatedContext().firestore();
}

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL  ${name}`);
    console.error(`      ${err?.message || err}`);
    failed += 1;
  }
}

async function main() {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync(RULES_PATH, 'utf8'),
      host: '127.0.0.1',
      port: 8080,
    },
  });

  await testEnv.clearFirestore();
  await seed();

  // ---- Logged-out / public ----
  await check('unauth can read public services', async () => {
    await assertSucceeds(getDoc(doc(unauthDb(), 'services/svc1')));
  });
  await check('unauth can read public gallery', async () => {
    await assertSucceeds(getDoc(doc(unauthDb(), 'gallery/g1')));
  });
  await check('unauth cannot read confidential stylist records', async () => {
    await assertFails(getDoc(doc(unauthDb(), 'stylists/stylist1')));
  });
  await check('unauth can read public stylist cards without commission', async () => {
    const snap = await assertSucceeds(getDoc(doc(unauthDb(), 'publicStylists/stylist1')));
    assert.equal(snap.data()?.commissionRate, undefined);
  });
  await check('unauth can read loyalty rewards', async () => {
    await assertSucceeds(getDoc(doc(unauthDb(), 'loyaltyRewards/r1')));
  });
  await check('unauth can read salon profile', async () => {
    await assertSucceeds(getDoc(doc(unauthDb(), 'salons/truelengths-main')));
  });
  await check('unauth cannot write services', async () => {
    await assertFails(setDoc(doc(unauthDb(), 'services/hack'), { name: 'x' }));
  });
  await check('unauth cannot read users', async () => {
    await assertFails(getDoc(doc(unauthDb(), 'users/customer1')));
  });
  await check('unauth cannot read appointments', async () => {
    await assertFails(getDoc(doc(unauthDb(), 'appointments/apt1')));
  });
  await check('unauth cannot read staffInvites', async () => {
    await assertFails(getDoc(doc(unauthDb(), 'staffInvites/invA')));
  });
  await check('unauth cannot read inventory', async () => {
    await assertFails(getDoc(doc(unauthDb(), 'inventory/inv1')));
  });
  await check('unauth cannot read gift cards', async () => {
    await assertFails(getDoc(doc(unauthDb(), 'giftCards/gc1')));
  });

  // ---- Customer ----
  const customer = () => authedDb('customer1');
  await check('customer reads own profile', async () => {
    await assertSucceeds(getDoc(doc(customer(), 'users/customer1')));
  });
  await check('customer cannot read other customer profile', async () => {
    await assertFails(getDoc(doc(customer(), 'users/customer2')));
  });
  await check('customer cannot read owner profile', async () => {
    await assertFails(getDoc(doc(customer(), 'users/owner1')));
  });
  await check('customer cannot read stylist auth profile', async () => {
    await assertFails(getDoc(doc(customer(), 'users/stylist1')));
  });
  await check('customer cannot escalate own role', async () => {
    await assertFails(updateDoc(doc(customer(), 'users/customer1'), { role: 'owner' }));
  });
  await check('customer cannot change own status', async () => {
    await assertFails(updateDoc(doc(customer(), 'users/customer1'), { status: 'disabled' }));
  });
  await check('customer cannot change own salonId', async () => {
    await assertFails(updateDoc(doc(customer(), 'users/customer1'), { salonId: 'other-salon' }));
  });
  await check('customer can update own name', async () => {
    await assertSucceeds(updateDoc(doc(customer(), 'users/customer1'), { name: 'Updated' }));
  });
  await check('customer reads own appointment', async () => {
    await assertSucceeds(getDoc(doc(customer(), 'appointments/apt1')));
  });
  await check('customer cannot read other customer appointment', async () => {
    await assertFails(getDoc(doc(customer(), 'appointments/apt2')));
  });
  await check('customer cannot read inventory', async () => {
    await assertFails(getDoc(doc(customer(), 'inventory/inv1')));
  });
  await check('customer cannot write services', async () => {
    await assertFails(updateDoc(doc(customer(), 'services/svc1'), { price: 1 }));
  });
  await check('customer cannot read staffInvites', async () => {
    await assertFails(getDoc(doc(customer(), 'staffInvites/invA')));
  });
  await check('customer cannot create appointments from the client', async () => {
    await assertFails(
      setDoc(doc(customer(), 'appointments/apt-new'), {
        id: 'apt-new',
        customerId: 'customer1',
        serviceId: 'svc1',
        stylistId: 'stylist1',
        salonId: 'truelengths-main',
        status: 'upcoming',
        date: '2026-09-11',
        time: '11:00 AM',
        price: 75,
      })
    );
  });
  await check('customer cannot create appointment for someone else', async () => {
    await assertFails(
      setDoc(doc(customer(), 'appointments/apt-steal'), {
        id: 'apt-steal',
        customerId: 'customer2',
        serviceId: 'svc1',
        stylistId: 'stylist1',
        salonId: 'truelengths-main',
        status: 'upcoming',
        date: '2026-09-11',
        time: '12:00 PM',
        price: 75,
      })
    );
  });
  await check('customer can cancel own appointment without changing staff fields', async () => {
    await assertSucceeds(
      updateDoc(doc(customer(), 'appointments/apt1'), { status: 'canceled' })
    );
  });
  await check('customer cannot reassign stylist on own appointment', async () => {
    await assertFails(
      updateDoc(doc(customer(), 'appointments/apt1'), { stylistId: 'other' })
    );
  });
  await check('customer reads own gift card', async () => {
    await assertSucceeds(getDoc(doc(customer(), 'giftCards/gc1')));
  });
  await check('customer cannot approve stylist', async () => {
    await assertFails(updateDoc(doc(customer(), 'users/pending1'), { status: 'active' }));
  });
  await check('customer cannot create owner profile', async () => {
    await assertFails(
      setDoc(doc(authedDb('customer-new'), 'users/customer-new'), {
        uid: 'customer-new',
        email: 'new@example.com',
        role: 'owner',
        status: 'active',
        salonId: 'truelengths-main',
      })
    );
  });

  // ---- Stylist invitation registration ----
  const invited = () => authedDb('invited1', 'invited@example.com');
  await check('invited user can get only their matching pending invite', async () => {
    await assertSucceeds(getDoc(doc(invited(), 'staffInvites/invA')));
    await assertFails(getDoc(doc(authedDb('wrong1', 'wrong@example.com'), 'staffInvites/invA')));
  });
  await check('invited user cannot list staff invitations', async () => {
    await assertFails(getDocs(collection(invited(), 'staffInvites')));
  });
  await check('invited user cannot alter protected invitation fields', async () => {
    await assertFails(updateDoc(doc(invited(), 'staffInvites/invA'), { email: 'other@example.com' }));
  });
  await check('auth user cannot self-register as stylist without an invite', async () => {
    await assertFails(
      setDoc(doc(authedDb('noinvite1', 'noinvite@example.com'), 'users/noinvite1'), {
        uid: 'noinvite1',
        email: 'noinvite@example.com',
        name: 'No Invite',
        role: 'stylist',
        status: 'pending',
        salonId: 'truelengths-main',
        inviteCode: 'DOES-NOT-EXIST',
      })
    );
  });
  await check('invited user can atomically consume invite and create pending stylist profile', async () => {
    const db = invited();
    const batch = writeBatch(db);
    batch.update(doc(db, 'staffInvites/invA'), {
      status: 'used',
      usedByUid: 'invited1',
      updatedAt: 'now',
    });
    batch.set(doc(db, 'users/invited1'), {
      uid: 'invited1',
      email: 'invited@example.com',
      name: 'Invited Stylist',
      role: 'stylist',
      status: 'pending',
      salonId: 'truelengths-main',
      inviteCode: 'invA',
    });
    await assertSucceeds(batch.commit());
  });
  await check('used invite cannot be read or reused by invitee', async () => {
    await assertFails(getDoc(doc(invited(), 'staffInvites/invA')));
    await assertFails(
      updateDoc(doc(invited(), 'staffInvites/invA'), {
        status: 'used',
        usedByUid: 'invited1',
      })
    );
  });

  // ---- Pending stylist ----
  const pending = () => authedDb('pending1');
  await check('pending stylist can read own profile', async () => {
    await assertSucceeds(getDoc(doc(pending(), 'users/pending1')));
  });
  await check('pending stylist cannot read appointments', async () => {
    await assertFails(getDoc(doc(pending(), 'appointments/apt1')));
  });
  await check('pending stylist cannot read inventory', async () => {
    await assertFails(getDoc(doc(pending(), 'inventory/inv1')));
  });
  await check('pending stylist cannot write formulas', async () => {
    await assertFails(
      setDoc(doc(pending(), 'formulas/fx'), {
        id: 'fx',
        clientId: 'customer1',
        stylistName: 'x',
      })
    );
  });
  await check('pending stylist cannot self-activate', async () => {
    await assertFails(updateDoc(doc(pending(), 'users/pending1'), { status: 'active' }));
  });
  await check('pending stylist cannot escalate to owner', async () => {
    await assertFails(updateDoc(doc(pending(), 'users/pending1'), { role: 'owner' }));
  });

  // ---- Active stylist ----
  const stylist = () => authedDb('stylist1');
  await check('stylist reads customer profile', async () => {
    await assertSucceeds(getDoc(doc(stylist(), 'users/customer1')));
  });
  await check('stylist cannot read owner profile', async () => {
    await assertFails(getDoc(doc(stylist(), 'users/owner1')));
  });
  await check('stylist cannot escalate to owner', async () => {
    await assertFails(updateDoc(doc(stylist(), 'users/stylist1'), { role: 'owner' }));
  });
  await check('stylist cannot change another user role', async () => {
    await assertFails(updateDoc(doc(stylist(), 'users/customer1'), { role: 'owner' }));
  });
  await check('stylist cannot approve pending staff', async () => {
    await assertFails(updateDoc(doc(stylist(), 'users/pending1'), { status: 'active' }));
  });
  await check('stylist can read appointments', async () => {
    await assertSucceeds(getDoc(doc(stylist(), 'appointments/apt1')));
  });
  await check('stylist can read inventory', async () => {
    await assertSucceeds(getDoc(doc(stylist(), 'inventory/inv1')));
  });
  await check('stylist cannot write inventory', async () => {
    await assertFails(updateDoc(doc(stylist(), 'inventory/inv1'), { stockCount: 99 }));
  });
  await check('stylist can write formulas', async () => {
    await assertSucceeds(
      setDoc(doc(stylist(), 'formulas/f2'), {
        id: 'f2',
        clientId: 'customer1',
        clientName: 'Customer One',
        stylistName: 'Stylist',
        serviceName: 'Color',
        date: '2026-09-12',
        salonId: 'truelengths-main',
      })
    );
  });
  await check('stylist cannot read staffInvites', async () => {
    await assertFails(getDoc(doc(stylist(), 'staffInvites/invA')));
  });
  await check('stylist cannot write services', async () => {
    await assertFails(updateDoc(doc(stylist(), 'services/svc1'), { price: 9 }));
  });
  await check('stylist can update own stylist directory card', async () => {
    await assertSucceeds(updateDoc(doc(stylist(), 'stylists/stylist1'), { bio: 'Updated bio' }));
  });

  // ---- Owner bootstrap / unauthorized owner access ----
  await check('email alone cannot create owner profile', async () => {
    await assertFails(
      setDoc(doc(authedDb('intruder1', 'truelengths@comcast.net'), 'users/intruder1'), {
        uid: 'intruder1',
        email: 'truelengths@comcast.net',
        name: 'Intruder',
        role: 'owner',
        status: 'active',
        salonId: 'truelengths-main',
      })
    );
  });
  await check('random auth user cannot create owner profile', async () => {
    await assertFails(
      setDoc(doc(authedDb('rand1', 'rand@example.com'), 'users/rand1'), {
        uid: 'rand1',
        email: 'rand@example.com',
        role: 'owner',
        status: 'active',
        salonId: 'truelengths-main',
      })
    );
  });

  // ---- Active owner ----
  const owner = () => authedDb('owner1', 'truelengths@comcast.net');
  await check('owner cannot publish a private avatar reference on a public stylist card', async () => {
    const card = doc(owner(), 'publicStylists/stylist1');
    await assertFails(updateDoc(card, {
      avatar: 'https://firebasestorage.googleapis.com/v0/b/bucket/o/users%2Fstylist1%2Favatar?alt=media&token=fixture-token',
    }));
    await assertFails(updateDoc(card, { avatar: '/api/avatars/stylist1' }));
    await assertFails(updateDoc(card, {
      avatar: 'https://firebasestorage.googleapis.com/v0/b/bucket/o/public%2Fstylists%2Fstylist1%2Favatar?alt=media&token=fixture-token',
    }));
    await assertSucceeds(updateDoc(card, { avatar: 'https://images.unsplash.com/photo-public-card' }));
    await assertSucceeds(updateDoc(card, {
      avatar: 'https://firebasestorage.googleapis.com/v0/b/bucket/o/public%2Fstylists%2Fstylist1%2Favatar?alt=media',
    }));
    await assertSucceeds(updateDoc(card, { avatar: '' }));
    const stored = await assertSucceeds(getDoc(doc(unauthDb(), 'publicStylists/stylist1')));
    assert.equal(stored.data()?.avatar, '');
    assert.equal(JSON.stringify(stored.data()).includes('token='), false);
    assert.equal(JSON.stringify(stored.data()).includes('/api/avatars/'), false);
  });
  await check('owner reads all user profiles', async () => {
    await assertSucceeds(getDoc(doc(owner(), 'users/customer1')));
    await assertSucceeds(getDoc(doc(owner(), 'users/stylist1')));
    await assertSucceeds(getDoc(doc(owner(), 'users/owner1')));
    await assertSucceeds(getDoc(doc(owner(), 'users/pending1')));
  });
  await check('owner can approve stylist', async () => {
    await assertSucceeds(updateDoc(doc(owner(), 'users/pending1'), { status: 'active' }));
  });
  await check('owner cannot disable or reactivate accounts from the client SDK', async () => {
    await assertFails(updateDoc(doc(owner(), 'users/stylist1'), { status: 'disabled' }));
    await assertFails(updateDoc(doc(owner(), 'users/customer1'), { status: 'disabled' }));
  });
  await check('disabled stylist loses operational access', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'users/stylist1'), { status: 'disabled' });
      await updateDoc(doc(context.firestore(), 'stylists/stylist1'), { active: false });
    });
    await assertFails(getDoc(doc(stylist(), 'appointments/apt1')));
    await assertFails(updateDoc(doc(owner(), 'users/stylist1'), { status: 'active' }));
  });
  await check('admin-equivalent seed can restore stylist access for later checks', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await updateDoc(doc(context.firestore(), 'users/stylist1'), { status: 'active' });
      await updateDoc(doc(context.firestore(), 'stylists/stylist1'), { active: true });
    });
  });
  await check('owner can permanently remove stylist Firestore profiles', async () => {
    const db = owner();
    const batch = writeBatch(db);
    batch.delete(doc(db, 'users/removable1'));
    batch.delete(doc(db, 'stylists/removable1'));
    await assertSucceeds(batch.commit());
  });
  await check('owner can manage services', async () => {
    await assertSucceeds(updateDoc(doc(owner(), 'services/svc1'), { price: 80 }));
  });
  await check('owner can manage inventory', async () => {
    await assertSucceeds(updateDoc(doc(owner(), 'inventory/inv1'), { stockCount: 10 }));
  });
  await check('legacy inventory without a purchase link stays hidden from customers', async () => {
    await assertSucceeds(getDoc(doc(stylist(), 'inventory/inv1')));
    await assertFails(getDoc(doc(customer(), 'inventory/inv1')));
  });
  await check('owner can store an https purchase link', async () => {
    await assertSucceeds(
      updateDoc(doc(owner(), 'inventory/inv1'), {
        purchaseUrl: 'https://www.amazon.com/dp/example',
        supplier: 'Amazon',
      })
    );
  });
  await check('stylist cannot store a purchase link or receive stock', async () => {
    await assertFails(
      updateDoc(doc(stylist(), 'inventory/inv1'), {
        purchaseUrl: 'https://supplier.example/serum',
        stockCount: 20,
      })
    );
  });
  await check('owner can manage salon profile', async () => {
    await assertSucceeds(
      updateDoc(doc(owner(), 'salons/truelengths-main'), { name: 'True Lengths Salon' })
    );
  });
  await check('owner can read staffInvites and cannot write them from the client', async () => {
    await assertSucceeds(getDoc(doc(owner(), 'staffInvites/invA')));
    await assertFails(
      setDoc(doc(owner(), 'staffInvites/invB'), {
        inviteId: 'invB',
        role: 'stylist',
        status: 'pending',
        salonId: 'truelengths-main',
        expiresAt: Timestamp.fromDate(new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)),
      })
    );
    await assertFails(updateDoc(doc(owner(), 'staffInvites/invA'), { status: 'revoked' }));
  });
  await check('owner can delete appointment', async () => {
    await assertSucceeds(deleteDoc(doc(owner(), 'appointments/apt2')));
  });
  await check('owner cannot promote a member to owner', async () => {
    await assertFails(updateDoc(doc(owner(), 'users/customer1'), { role: 'owner' }));
  });
  await check('private salon records cannot be read or listed across salons', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, 'users/otherOwner'), {
        uid: 'otherOwner',
        email: 'other-owner@example.com',
        name: 'Other Owner',
        role: 'owner',
        status: 'active',
        salonId: 'other-salon',
      });
      await setDoc(doc(db, 'users/disabled1'), {
        uid: 'disabled1',
        email: 'disabled@example.com',
        name: 'Disabled Customer',
        role: 'customer',
        status: 'disabled',
        salonId: 'truelengths-main',
      });
      await setDoc(doc(db, 'appointments/other-apt'), {
        id: 'other-apt',
        salonId: 'other-salon',
        customerId: 'other-customer',
        stylistId: 'other-stylist',
        status: 'upcoming',
        date: '2026-09-10',
        price: 75,
      });
      await setDoc(doc(db, 'appointments/main-dated'), {
        id: 'main-dated',
        salonId: 'truelengths-main',
        customerId: 'customer1',
        stylistId: 'stylist1',
        status: 'upcoming',
        date: '2026-09-12',
        price: 75,
      });
      await setDoc(doc(db, 'appointments/disabled-apt'), {
        id: 'disabled-apt',
        salonId: 'truelengths-main',
        customerId: 'disabled1',
        stylistId: 'stylist1',
        status: 'upcoming',
        date: '2026-09-12',
        price: 75,
      });
      await setDoc(doc(db, 'formulas/other-formula'), {
        id: 'other-formula',
        salonId: 'other-salon',
        clientId: 'other-customer',
      });
      await setDoc(doc(db, 'staffInvites/other-invite'), {
        inviteId: 'other-invite',
        email: 'other-invite@example.com',
        salonId: 'other-salon',
        role: 'stylist',
        status: 'pending',
      });
      await setDoc(doc(db, 'giftCards/other-card'), {
        id: 'other-card',
        createdByUid: 'other-customer',
        salonId: 'other-salon',
        currentBalance: 50,
        initialBalance: 50,
        code: 'TL-OTHERCARD01',
      });
      await setDoc(doc(db, 'giftCards/main-card'), {
        id: 'main-card',
        createdByUid: 'customer1',
        salonId: 'truelengths-main',
        currentBalance: 50,
        initialBalance: 50,
        code: 'TL-MAINCARD001',
      });
      await setDoc(doc(db, 'services/other-svc'), {
        id: 'other-svc',
        salonId: 'other-salon',
        name: 'Other Silk Press',
        price: 90,
      });
    });
    const main = owner();
    const other = authedDb('otherOwner', 'other-owner@example.com');
    const disabled = authedDb('disabled1', 'disabled@example.com');
    await assertFails(getDoc(doc(main, 'appointments/other-apt')));
    await assertFails(getDoc(doc(main, 'formulas/other-formula')));
    await assertFails(getDoc(doc(main, 'staffInvites/other-invite')));
    await assertFails(getDoc(doc(main, 'giftCards/other-card')));
    await assertFails(updateDoc(doc(main, 'giftCards/other-card'), { currentBalance: 0 }));
    await assertFails(getDocs(collection(main, 'appointments')));
    await assertFails(getDocs(collection(main, 'staffInvites')));
    await assertFails(getDocs(collection(main, 'giftCards')));
    await assertFails(getDocs(collection(main, 'services')));
    await assertFails(getDoc(doc(other, 'appointments/apt1')));
    await assertFails(getDoc(doc(other, 'giftCards/main-card')));
    await assertFails(getDoc(doc(disabled, 'appointments/disabled-apt')));
    await assertFails(setDoc(doc(customer(), 'giftCards/forged-card'), {
      createdByUid: 'customer1',
      salonId: 'truelengths-main',
      initialBalance: 10000,
      currentBalance: 10000,
      code: 'TL-FORGEDCARD01',
    }));
    await assertFails(setDoc(doc(customer(), 'giftCards/valid-card'), {
      createdByUid: 'customer1',
      salonId: 'truelengths-main',
      initialBalance: 100,
      currentBalance: 100,
      code: 'TL-VALIDCARD001',
    }));
    await assertFails(getDoc(doc(customer(), 'stylists/stylist1')));
    await assertSucceeds(getDoc(doc(customer(), 'publicStylists/stylist1')));
    await assertFails(setDoc(doc(authedDb('customer-enroll', 'enroll@example.com'), 'users/customer-enroll'), {
      uid: 'customer-enroll',
      id: 'customer-enroll',
      name: 'Enroll',
      email: 'enroll@example.com',
      role: 'customer',
      status: 'active',
      salonId: 'other-salon',
    }));
    await assertFails(updateDoc(doc(main, 'giftCards/main-card'), { currentBalance: 500 }));
    await assertFails(updateDoc(doc(main, 'giftCards/main-card'), { currentBalance: 25 }));
    await assertFails(updateDoc(doc(main, 'giftCards/main-card'), { currentBalance: 50 }));
    await assertFails(setDoc(doc(main, 'staffInvites/no-salon'), {
      inviteId: 'no-salon',
      role: 'stylist',
      status: 'pending',
    }));
    await assertFails(updateDoc(doc(stylist(), 'stylists/stylist1'), { commissionRate: 0.9 }));
    const listed = await assertSucceeds(getDocs(query(
      collection(main, 'appointments'),
      where('salonId', '==', 'truelengths-main')
    )));
    const ids = listed.docs.map((item) => item.id);
    assert.equal(ids.includes('main-dated'), true);
    assert.equal(ids.includes('other-apt'), false);
    const cards = await assertSucceeds(getDocs(query(
      collection(main, 'giftCards'),
      where('salonId', '==', 'truelengths-main')
    )));
    const cardIds = cards.docs.map((item) => item.id);
    assert.equal(cardIds.includes('main-card'), true);
    assert.equal(cardIds.includes('other-card'), false);
  });
  await check('default unknown collection denied for owner and customer', async () => {
    await assertFails(getDoc(doc(owner(), 'secrets/x')));
    await assertFails(setDoc(doc(customer(), 'secrets/x'), { a: 1 }));
  });

  await runInventoryChecks(testEnv, check);
  await runMarketingChecks(testEnv, check);
  await runAiSecurityChecks(testEnv, check);
  await runLoyaltyChecks(testEnv, check);
  await runNotificationChecks(testEnv, check);
  await runCommercialSecurityChecks(testEnv, check);
  await runLaunchBlockerChecks(testEnv, check);
  await runIndependentRemediationChecks(testEnv, check);

  console.log(`\n${passed} passed, ${failed} failed`);
  await testEnv.cleanup();
  if (failed > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error(err);
  try {
    await testEnv?.cleanup();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
