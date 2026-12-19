/**
 * Storage rules tests. Private avatars are closed to client SDKs.
 * Public stylist profile images remain readable.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import assert from 'node:assert/strict';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import { getBytes, ref, uploadBytes } from 'firebase/storage';

assert.match(
  process.env.FIREBASE_STORAGE_EMULATOR_HOST || '',
  /^(127\.0\.0\.1|localhost):\d+$/,
  'Storage rules tests require a loopback Storage emulator.'
);

const PROJECT_ID = 'demo-truelengths-storage';
const rules = readFileSync(resolve(process.cwd(), 'storage.rules'), 'utf8');
const testEnv = await initializeTestEnvironment({
  projectId: PROJECT_ID,
  storage: { rules },
});

const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]);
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
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const storage = context.storage();
    await uploadBytes(ref(storage, 'users/customer-a/avatar'), jpeg, { contentType: 'image/jpeg' });
    await uploadBytes(ref(storage, 'public/stylists/stylist-a/avatar'), jpeg, { contentType: 'image/jpeg' });
  });

  const customer = testEnv.authenticatedContext('customer-a').storage();
  const stranger = testEnv.authenticatedContext('customer-b').storage();
  const anonymous = testEnv.unauthenticatedContext().storage();

  await check('signed-in users cannot read private avatar objects', async () => {
    await assertFails(getBytes(ref(customer, 'users/customer-a/avatar')));
    await assertFails(getBytes(ref(stranger, 'users/customer-a/avatar')));
  });

  await check('clients cannot write private avatar objects', async () => {
    await assertFails(uploadBytes(ref(customer, 'users/customer-a/avatar'), jpeg, { contentType: 'image/jpeg' }));
  });

  await check('public stylist profile images remain readable without auth', async () => {
    await assertSucceeds(getBytes(ref(anonymous, 'public/stylists/stylist-a/avatar')));
  });

  await check('clients cannot write public stylist profile images', async () => {
    await assertFails(uploadBytes(ref(customer, 'public/stylists/stylist-a/avatar'), jpeg, { contentType: 'image/jpeg' }));
  });
} finally {
  await testEnv.cleanup();
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
