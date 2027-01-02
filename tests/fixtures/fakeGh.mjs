#!/usr/bin/env node
/** Fake `gh api` executable backed by a JSON file, serialized with a lock directory. */
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
import { handle } from './fakeGitHub.mjs';

const file = process.env.FAKE_GH_STATE;
const [command, , method, path, inputFlag] = process.argv.slice(2);
if (command !== 'api') {
  console.error(`fake gh: unsupported command ${command}`);
  process.exit(1);
}
const body = inputFlag === '--input' ? JSON.parse(readFileSync(0, 'utf8')) : undefined;
const pause = new Int32Array(new SharedArrayBuffer(4));
for (;;) {
  try { mkdirSync(`${file}.lock`); break; } catch { Atomics.wait(pause, 0, 0, 5); }
}
let code = 0;
try {
  const state = JSON.parse(readFileSync(file, 'utf8'));
  const result = handle(state, method, path, body);
  if (method !== 'GET') writeFileSync(file, JSON.stringify(state));
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  process.stderr.write(error.message);
  code = 1;
} finally {
  rmdirSync(`${file}.lock`);
}
process.exitCode = code;
