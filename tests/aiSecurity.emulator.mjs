import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { runAiSecurityChecks } from './aiSecurity.persistence.mjs';

// Never initialize an Admin test client without a local emulator destination.
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(127\.0\.0\.1|localhost):\d+$/);
const testEnv = await initializeTestEnvironment({
  projectId: 'demo-truelengths-ai',
  firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
});
let passed = 0;
let failed = 0;
try {
  await testEnv.clearFirestore();
  await runAiSecurityChecks(testEnv, async (name, work) => {
    try { await work(); passed++; console.log(`PASS ${name}`); }
    catch (error) { failed++; console.error(`FAIL ${name}`, error); }
  });
  console.log(`${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
} finally { await testEnv.cleanup(); }
