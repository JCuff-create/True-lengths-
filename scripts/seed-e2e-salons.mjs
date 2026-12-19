#!/usr/bin/env node
/**
 * Seeds two independent emulator salons for browser checks.
 * Refuses to run unless Auth and Firestore emulators are on loopback.
 */
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };

const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST || '';
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || '';
if (!/^(127\.0\.0\.1|localhost):\d+$/.test(firestoreHost) || !/^(127\.0\.0\.1|localhost):\d+$/.test(authHost)) {
  console.error('Refusing to seed: Auth and Firestore emulators must be on loopback.');
  process.exit(1);
}

const app = getApps()[0] || initializeApp({
  projectId: process.env.GCLOUD_PROJECT || process.env.VITE_FIREBASE_PROJECT_ID || 'demo-truelengths-e2e',
});
const auth = getAuth(app);
const db = firebaseConfig.firestoreDatabaseId
  ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
  : getFirestore(app);

const password = 'E2eTest!234';
const accounts = [
  { uid: 'e2e-owner-a', email: 'owner-a@e2e.truelengths.test', role: 'owner', salonId: 'salon-a', name: 'Owner A' },
  { uid: 'e2e-stylist-a', email: 'stylist-a@e2e.truelengths.test', role: 'stylist', salonId: 'salon-a', name: 'Stylist A' },
  { uid: 'e2e-customer-a', email: 'customer-a@e2e.truelengths.test', role: 'customer', salonId: 'salon-a', name: 'Customer A' },
  { uid: 'e2e-owner-b', email: 'owner-b@e2e.truelengths.test', role: 'owner', salonId: 'salon-b', name: 'Owner B' },
  { uid: 'e2e-stylist-b', email: 'stylist-b@e2e.truelengths.test', role: 'stylist', salonId: 'salon-b', name: 'Stylist B' },
  { uid: 'e2e-customer-b', email: 'customer-b@e2e.truelengths.test', role: 'customer', salonId: 'salon-b', name: 'Customer B' },
];

await db.doc('salons/salon-a').set({ id: 'salon-a', name: 'Salon A', salonId: 'salon-a' });
await db.doc('salons/salon-b').set({ id: 'salon-b', name: 'Salon B', salonId: 'salon-b' });

for (const account of accounts) {
  try {
    await auth.createUser({ uid: account.uid, email: account.email, password, displayName: account.name });
  } catch (error) {
    if (error?.code !== 'auth/uid-already-exists' && error?.code !== 'auth/email-already-exists') throw error;
    await auth.updateUser(account.uid, { password, disabled: false, displayName: account.name });
  }
  await db.doc(`users/${account.uid}`).set({
    uid: account.uid,
    id: account.uid,
    email: account.email,
    name: account.name,
    role: account.role,
    status: 'active',
    salonId: account.salonId,
    avatar: '',
    phone: '',
  });
  if (account.role === 'stylist') {
    const directory = {
      id: account.uid,
      name: account.name,
      roleTitle: 'Stylist',
      bio: `${account.name} at ${account.salonId}`,
      avatar: '',
      rating: 5,
      totalReviews: 0,
      specialties: [],
      salonId: account.salonId,
      active: true,
    };
    await db.doc(`stylists/${account.uid}`).set({ ...directory, commissionRate: 0.5, email: account.email });
    await db.doc(`publicStylists/${account.uid}`).set(directory);
  }
}

await db.doc('services/svc-a').set({ id: 'svc-a', name: 'Salon A Silk Press', price: 80, duration: 90, salonId: 'salon-a', category: 'Silk Press' });
await db.doc('services/svc-b').set({ id: 'svc-b', name: 'Salon B Silk Press', price: 85, duration: 90, salonId: 'salon-b', category: 'Silk Press' });

console.log(JSON.stringify({
  password,
  accounts: accounts.map(({ email, role, salonId }) => ({ email, role, salonId })),
}, null, 2));
