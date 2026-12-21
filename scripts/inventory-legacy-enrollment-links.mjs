#!/usr/bin/env node
/**
 * Read-only inventory of salon enrollment credentials.
 * Never writes, revokes, or backfills records.
 * Production scans are refused unless an operator later authorizes a separate read-only run.
 */
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST || '';
const loopback = /^(127\.0\.0\.1|localhost):\d+$/.test(emulatorHost);
const allowProductionRead = process.argv.includes('--read-only-production');

if (!loopback && !allowProductionRead) {
  console.error('Refusing to scan. Set FIRESTORE_EMULATOR_HOST to a loopback emulator, or pass --read-only-production after a reviewed authorization.');
  process.exit(1);
}

if (process.argv.includes('--execute') || process.argv.includes('--write') || process.argv.includes('--revoke')) {
  console.error('This inventory is read-only. Writes, revocations, and expiry backfills are not supported.');
  process.exit(1);
}

const app = getApps()[0] || initializeApp({
  projectId: process.env.GCLOUD_PROJECT || (loopback ? 'demo-truelengths-legacy-links' : firebaseConfig.projectId),
});
const db = firebaseConfig.firestoreDatabaseId
  ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
  : getFirestore(app);

function expiresAtMs(value) {
  if (value == null || value === '') return null;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : Number.NaN;
  }
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toMillis === 'function') return value.toMillis();
  return Number.NaN;
}

const snapshot = await db.collection('salonEnrollmentLinks').limit(5001).get();
if (snapshot.size > 5000) {
  console.error('Enrollment-link inventory exceeds the scan cap.');
  process.exit(1);
}

const now = Date.now();
const rows = snapshot.docs.map((doc) => {
  const data = doc.data() || {};
  const expires = expiresAtMs(data.expiresAt);
  let expiry = 'valid';
  if (expires == null) expiry = 'missing';
  else if (!Number.isFinite(expires)) expiry = 'invalid';
  else if (expires <= now) expiry = 'expired';
  return {
    linkId: doc.id,
    salonId: typeof data.salonId === 'string' ? data.salonId : null,
    type: data.type || null,
    status: data.status || null,
    expiry,
    expiresAt: data.expiresAt ?? null,
  };
});

const legacy = rows.filter((row) => row.expiry === 'missing' || row.expiry === 'invalid');
const unusedLegacy = legacy.filter((row) => row.status === 'active');

console.log(JSON.stringify({
  scanned: rows.length,
  missingOrInvalidExpiry: legacy.length,
  unusedActiveLegacy: unusedLegacy.length,
  wrote: 0,
  productionWrite: false,
  links: unusedLegacy,
}, null, 2));
