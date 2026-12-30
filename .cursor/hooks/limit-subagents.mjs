#!/usr/bin/env node
import { stdin } from 'node:process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const input = JSON.parse(await readStdin());
const type = String(input.subagent_type || '');
const task = String(input.task || '');
const parent = String(input.parent_conversation_id || 'unknown');
const limits = JSON.parse(fs.readFileSync(new URL('../workflow/limits.json', import.meta.url), 'utf8'));

if (type === 'best-of-n-runner') {
  deny('Best-of-n runs are disabled to cap API spending.');
}

if (/\b(merge|deploy|production write|branch protection)\b/i.test(task) && /\b(now|immediately|without approval)\b/i.test(task)) {
  deny('Subagents cannot merge, deploy, or change production without the owner\'s explicit approval.');
}

const statePath = path.join(os.tmpdir(), 'true-lengths-subagent-caps.json');
const state = readState(statePath);
const session = state[parent] || { count: 0, startedAt: Date.now() };

if (Date.now() - session.startedAt > 6 * 60 * 60 * 1000) {
  session.count = 0;
  session.startedAt = Date.now();
}

if (session.count >= limits.maxSubagentsPerSession) {
  deny(`Subagent cap reached (${limits.maxSubagentsPerSession} per session).`);
}

session.count += 1;
state[parent] = session;
fs.writeFileSync(statePath, JSON.stringify(state));
allow();

function deny(reason) {
  process.stdout.write(JSON.stringify({ permission: 'deny', user_message: reason }));
  process.exit(0);
}

function allow() {
  process.stdout.write(JSON.stringify({ permission: 'allow' }));
  process.exit(0);
}

function readState(statePath) {
  try {
    return JSON.parse(fs.readFileSync(statePath, 'utf8'));
  } catch {
    return {};
  }
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    stdin.setEncoding('utf8');
    stdin.on('data', (chunk) => {
      data += chunk;
    });
    stdin.on('end', () => resolve(data || '{}'));
    stdin.on('error', reject);
  });
}
