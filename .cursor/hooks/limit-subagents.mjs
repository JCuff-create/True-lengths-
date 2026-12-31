#!/usr/bin/env node
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkSubagentTask, readInput } from './policy.mjs';

const input = await readInput();
const type = String(input.subagent_type || '');
const task = String(input.task || '');
const parent = String(input.parent_conversation_id || 'unknown');
const limits = JSON.parse(fs.readFileSync(new URL('../workflow/limits.json', import.meta.url), 'utf8'));

if (type === 'best-of-n-runner') {
  deny('Best-of-n runs are disabled to cap API spending.');
}

const restricted = checkSubagentTask(task);
if (restricted) {
  deny(restricted);
}

const WINDOW_MS = 6 * 60 * 60 * 1000;
const owner = process.getuid?.() ?? 'user';
const sessionDir = path.join(os.tmpdir(), `true-lengths-subagent-caps-${owner}`, createHash('sha256').update(parent).digest('hex'));

if (!takeSlot(sessionDir, limits.maxSubagentsPerSession)) {
  deny(`Subagent cap reached (${limits.maxSubagentsPerSession} per session).`);
}
allow();

function deny(reason) {
  process.stdout.write(JSON.stringify({ permission: 'deny', user_message: reason }));
  process.exit(0);
}

function allow() {
  process.stdout.write(JSON.stringify({ permission: 'allow' }));
  process.exit(0);
}

/**
 * Each slot is a file that only one process can create, so concurrent hooks
 * cannot exceed the cap. A window starts when its first slot is taken.
 */
function takeSlot(dir, max) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let window = 0;
  for (const name of fs.readdirSync(dir)) {
    const match = /^(\d+)-\d+$/.exec(name);
    if (match) window = Math.max(window, Number(match[1]));
  }
  const first = fs.statSync(path.join(dir, `${window}-0`), { throwIfNoEntry: false });
  if (first && Date.now() - first.mtimeMs > WINDOW_MS) window += 1;

  for (let slot = 0; slot < max; slot += 1) {
    try {
      fs.closeSync(fs.openSync(path.join(dir, `${window}-${slot}`), 'wx', 0o600));
      return true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  return false;
}
