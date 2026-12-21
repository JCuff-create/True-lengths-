#!/usr/bin/env node
/**
 * Dry-run by default. Reports whether the three known private avatars have a
 * download token. It never prints token values or object URLs.
 *
 * A metadata write requires all of the following:
 * - --execute
 * - --authenticated-avatar-access-verified
 * - --owner-approved
 * - TRUE_LENGTHS_OWNER_APPROVAL=yes
 * Production writes are refused when any gate is missing.
 */
import { initializeApp, applicationDefault, getApps } from 'firebase-admin/app';
import { getStorage } from 'firebase-admin/storage';
import { planAvatarTokenRevocation, PRIVATE_AVATAR_OBJECTS } from '../src/server/avatarTokenRevocation.ts';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };

const execute = process.argv.includes('--execute');
const approved = process.argv.includes('--owner-approved') && process.env.TRUE_LENGTHS_OWNER_APPROVAL === 'yes';
const verified = process.argv.includes('--authenticated-avatar-access-verified');
const emulatorHost = process.env.FIREBASE_STORAGE_EMULATOR_HOST || '';
const loopback = /^(127\.0\.0\.1|localhost):\d+$/.test(emulatorHost);

if (execute && !verified) {
  console.error('Refusing token revocation until authenticated avatar access is verified.');
  process.exit(1);
}
if (execute && !loopback && !approved) {
  console.error('Refusing to write production Storage. Re-run only after owner approval, with --execute --owner-approved and TRUE_LENGTHS_OWNER_APPROVAL=yes.');
  process.exit(1);
}

if (!getApps().length) {
  initializeApp(loopback
    ? { projectId: process.env.GCLOUD_PROJECT || 'demo-truelengths-release', storageBucket: firebaseConfig.storageBucket }
    : { credential: applicationDefault(), projectId: firebaseConfig.projectId, storageBucket: firebaseConfig.storageBucket });
}

const bucket = getStorage().bucket(firebaseConfig.storageBucket);
const objects = [];
for (const name of PRIVATE_AVATAR_OBJECTS) {
  const file = bucket.file(name);
  const [exists] = await file.exists();
  if (!exists) continue;
  const [metadata] = await file.getMetadata();
  objects.push({
    name,
    hasDownloadToken: Boolean(metadata?.metadata?.firebaseStorageDownloadTokens),
  });
}

const plan = planAvatarTokenRevocation(objects);
let wrote = 0;
if (execute) {
  for (const item of plan) {
    if (item.action !== 'revoke') continue;
    const file = bucket.file(item.name);
    const [metadata] = await file.getMetadata();
    const next = { ...(metadata.metadata || {}) };
    delete next.firebaseStorageDownloadTokens;
    await file.setMetadata({ metadata: next });
    wrote += 1;
  }
}

console.log(JSON.stringify({
  execute,
  wrote,
  plan: plan.map(({ name, action }) => ({ name, action })),
}, null, 2));
