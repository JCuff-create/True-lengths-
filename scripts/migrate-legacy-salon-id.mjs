#!/usr/bin/env node
/**
 * Dry-run by default. Never assigns truelengths-main or any other default salon.
 * Live writes require --execute and a loopback Firestore emulator.
 */
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { planLegacySalonMigration, SALON_SCOPED_COLLECTIONS } from '../src/lib/legacySalonMigration.ts';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };

const execute = process.argv.includes('--execute');
const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST || '';
const loopback = /^(127\.0\.0\.1|localhost):\d+$/.test(emulatorHost);

if (execute && !loopback) {
  console.error('Refusing to write: --execute is allowed only against a loopback Firestore emulator.');
  process.exit(1);
}
if (!loopback) {
  console.error('Refusing to scan production. Set FIRESTORE_EMULATOR_HOST to a loopback emulator.');
  process.exit(1);
}

const app = getApps()[0] || initializeApp({
  projectId: process.env.GCLOUD_PROJECT || 'demo-truelengths-migrate',
});
const db = firebaseConfig.firestoreDatabaseId
  ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
  : getFirestore(app);

const records = [];
for (const collection of SALON_SCOPED_COLLECTIONS) {
  const snapshot = await db.collection(collection).limit(5001).get();
  if (snapshot.size > 5000) {
    console.error(`Collection ${collection} exceeds the dry-run scan cap.`);
    process.exit(1);
  }
  for (const doc of snapshot.docs) {
    records.push({ collection, id: doc.id, data: doc.data() });
  }
}

const plan = planLegacySalonMigration(records);
const summary = {
  scanned: plan.length,
  keep: plan.filter((item) => item.action === 'keep').length,
  propose: plan.filter((item) => item.action === 'propose').length,
  ambiguous: plan.filter((item) => item.action === 'ambiguous').length,
  execute,
  wrote: 0,
};

if (execute) {
  for (const item of plan) {
    if (item.action !== 'propose') continue;
    await db.doc(`${item.collection}/${item.id}`).update({ salonId: item.salonId });
    summary.wrote += 1;
  }
}

console.log(JSON.stringify({ summary, plan }, null, 2));
if (summary.ambiguous) process.exitCode = 2;
