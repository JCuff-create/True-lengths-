#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const issue = process.argv[2];
const runId = process.argv[3];

if (!issue || !runId) {
  console.error('Usage: node scripts/claim-agent-ticket.mjs <issue> <run-id>');
  process.exit(1);
}

const view = ghJson(['issue', 'view', issue, '--json', 'number,state,labels,title']);
const labels = new Set((view.labels || []).map((label) => label.name));

if (view.state !== 'OPEN') {
  fail(`Issue #${issue} is not open.`);
}
if (!labels.has('approved')) {
  fail(`Issue #${issue} is not approved.`);
}
if (labels.has('agent:blocked') || labels.has('agent:needs-owner') || labels.has('agent:ready-for-owner')) {
  fail(`Issue #${issue} is not claimable.`);
}
if (labels.has('agent:in-progress') && !labels.has('agent:changes-requested') && !labels.has('agent:queued')) {
  fail(`Issue #${issue} is already claimed.`);
}

gh(['issue', 'edit', issue, '--add-label', 'agent:in-progress', '--remove-label', 'agent:queued', '--remove-label', 'agent:changes-requested']);
gh(['issue', 'comment', issue, '--body', `agent-claim: ${runId}`]);

const comments = ghJson(['issue', 'view', issue, '--json', 'comments']).comments || [];
const claims = comments
  .filter((comment) => String(comment.body || '').startsWith('agent-claim: '))
  .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
const winner = claims[0];

if (!winner || !String(winner.body).includes(runId)) {
  fail(`Issue #${issue} was claimed by another run.`);
}

const refreshed = ghJson(['issue', 'view', issue, '--json', 'labels']);
const refreshedLabels = new Set((refreshed.labels || []).map((label) => label.name));
if (!refreshedLabels.has('agent:in-progress')) {
  fail(`Issue #${issue} lost the in-progress lock.`);
}

console.log(`Claimed issue #${issue} as ${runId}`);

function gh(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8' });
  if (result.status !== 0) {
    fail(result.stderr || result.stdout || `gh ${args.join(' ')} failed`);
  }
  return result.stdout;
}

function ghJson(args) {
  return JSON.parse(gh(args) || '{}');
}

function fail(message) {
  console.error(message);
  process.exit(2);
}
