#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { hasSecretContent, isSecretPath } from '../.cursor/hooks/policy.mjs';
import { createWorkflow, loadConfig, WorkflowError } from './agent-workflow-core.mjs';
import { createGitHubBackend } from './agent-workflow-github.mjs';

const USAGE = `Usage: node scripts/agent-workflow.mjs <command> <issue> [run-id] [options]
  status <issue>
  assign <issue> <run-id> --files <path,path> [--note-file <file>]
  claim <issue> <run-id>
  submit <issue> <run-id> --cycle <n> --pr <number> --sha <sha>
  start-qa <issue> <run-id>
  qa <issue> <run-id> --sha <sha> --result pass|fail [--note-file <file>]
  start-review <issue> <run-id>
  review <issue> <run-id> --sha <sha> --result pass|fail [--note-file <file>]
  escalate <issue> <run-id> --note-file <file>
  sync <issue>`;

const commands = {
  status: [1, (w, [i]) => w.status(i)],
  sync: [1, (w, [i]) => w.sync(i)],
  assign: [2, (w, [i, r], o) => w.assign(i, r, o)],
  claim: [2, (w, [i, r]) => w.claim(i, r)],
  submit: [2, (w, [i, r], o) => w.submit(i, r, o)],
  'start-qa': [2, (w, [i, r]) => w.startQa(i, r)],
  qa: [2, (w, [i, r], o) => w.recordQa(i, r, o)],
  'start-review': [2, (w, [i, r]) => w.startReview(i, r)],
  review: [2, (w, [i, r], o) => w.recordReview(i, r, o)],
  escalate: [2, (w, [i, r], o) => w.escalate(i, r, o)],
};

function credentialAssignment(name) {
  const upper = name.toUpperCase();
  if (upper === 'PASSWORD_RESET' || upper === 'MAXTOKENS') return false;
  if (/(?:^|_)(?:API_KEYS?|SECRETS?|TOKEN|PASSWORD|PRIVATE_KEY|CREDENTIALS?)(?:_|$)/.test(upper)) return true;
  return /(?:^|_)PRIVATE(?:_|$)/.test(upper) && /(?:^|_)KEYS?(?:_|$)/.test(upper);
}

function readNote(file) {
  if (isSecretPath(file)) throw new WorkflowError('SECRET_NOTE', 'Note files cannot be credential or environment files.', 1);
  let real = file;
  try { real = realpathSync(file); } catch { /* missing files fail on read */ }
  if (isSecretPath(real)) throw new WorkflowError('SECRET_NOTE', 'Note files cannot be credential or environment files.', 1);
  const note = readFileSync(file, 'utf8');
  const credential = [...note.matchAll(/(?:^|[\0\r\n])(?:export\s+|declare\s+-x\s+)?([A-Za-z_][A-Za-z0-9_]*)=/g)]
    .some((match) => credentialAssignment(match[1]));
  if (hasSecretContent(note) || credential) {
    throw new WorkflowError('SECRET_NOTE', 'Note files cannot contain credentials.', 1);
  }
  return note;
}

export async function main(argv) {
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: Object.fromEntries(['files', 'cycle', 'pr', 'sha', 'result', 'note-file'].map((name) => [name, { type: 'string' }])),
    });
    const [name, ...args] = positionals;
    const command = Object.hasOwn(commands, name ?? '') ? commands[name] : null;
    if (!command || args.length !== command[0]) throw new WorkflowError('USAGE', USAGE, 1);
    const options = { ...values };
    if (values['note-file']) options.note = readNote(values['note-file']);
    const config = loadConfig();
    const result = await command[1](createWorkflow(createGitHubBackend(config), config), args, options);
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    console.error(`${error.code ?? 'ERROR'}: ${error.message}`);
    return error instanceof WorkflowError ? error.exitCode : 1;
  }
}

export function isEntryPoint(url) {
  return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url));
}

if (isEntryPoint(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
