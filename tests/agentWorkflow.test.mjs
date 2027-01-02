import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createWorkflow, loadConfig, validateConfig } from '../scripts/agent-workflow-core.mjs';
import { createGitHubBackend } from '../scripts/agent-workflow-github.mjs';
import { addIssue, addPull, emptyState, handle, sha } from './fixtures/fakeGitHub.mjs';

const config = loadConfig();
const refused = (code) => (error) => error.code === code && error.exitCode === 2;

function setup() {
  const state = emptyState();
  const hooks = { before: null, after: null };
  const api = async (method, path, body) => {
    await new Promise((resolve) => setImmediate(resolve));
    await hooks.before?.(method, path, body);
    const result = structuredClone(handle(state, method, path, body));
    await hooks.after?.(method, path, body);
    return result;
  };
  const backend = createGitHubBackend(config, api);
  const flow = createWorkflow(backend, config);
  addIssue(state, 10);
  const labels = (n = 10) => state.issues[n].labels.filter((l) => l.startsWith('agent:')).sort();
  const writes = () => Object.keys(state.refs).length;
  const ticket = async (n = 10) => (await backend.readLedger()).tickets[n];
  const assign = (n = 10, files = `src/f${n}.ts`) => flow.assign(n, 'lead-1', { files });
  const submit = async (run, cycle, commit) => {
    if (state.pulls[50]) state.pulls[50].headSha = commit;
    else addPull(state, 50, 10, commit);
    return flow.submit(10, run, { cycle, pr: 50, sha: commit });
  };
  const qa = async (commit, result, run = 'qa-1') => {
    await flow.startQa(10, run);
    return flow.recordQa(10, run, { sha: commit, result, note: 'synthetic finding' });
  };
  const review = async (commit, result, run = 'rev-1') => {
    await flow.startReview(10, run);
    return flow.recordReview(10, run, { sha: commit, result, note: 'synthetic finding' });
  };
  const toQa = async () => { await assign(); await flow.claim(10, 'dev-1'); await submit('dev-1', 0, sha(100)); };
  return { state, hooks, backend, flow, labels, writes, ticket, assign, submit, qa, review, toQa };
}

/** Hold every ledger append until `count` writers have reached it. */
function barrier(t, count) {
  let waiting = 0;
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  t.hooks.before = async (method, path) => {
    if (method === 'POST' && path.endsWith('git/refs') && waiting < count) {
      waiting += 1;
      if (waiting === count) open();
      await gate;
    }
  };
  return () => waiting;
}

// Defect 1: historical claims blocked reassignment.
test('a new run can claim the next cycle after failed QA', async () => {
  const t = setup();
  await t.toQa();
  const failed = await t.qa(sha(100), 'fail');
  assert.equal(failed.state, 'changesRequested');
  assert.equal(failed.cycle, 1);
  const claimed = await t.flow.claim(10, 'dev-2');
  assert.equal(claimed.holder, 'dev-2');
  assert.equal(claimed.cycle, 1);
  assert.deepEqual(t.labels(), ['agent:in-progress']);
  t.state.pulls[50].headSha = sha(101);
  await assert.rejects(t.flow.submit(10, 'dev-1', { cycle: 1, pr: 50, sha: sha(101) }), refused('NOT_HOLDER'));
});

test('a reused run ID cannot submit with a stale cycle', async () => {
  const t = setup();
  await t.toQa();
  await t.qa(sha(100), 'fail');
  await t.flow.claim(10, 'dev-1');
  t.state.pulls[50].headSha = sha(101);
  await assert.rejects(t.flow.submit(10, 'dev-1', { cycle: 0, pr: 50, sha: sha(101) }), refused('STALE_CYCLE'));
  assert.equal((await t.flow.submit(10, 'dev-1', { cycle: 1, pr: 50, sha: sha(101) })).state, 'qa');
});

test('legacy claim comments are ignored', async () => {
  const t = setup();
  t.state.comments.push({ number: 10, body: 'agent-claim: old-run' });
  await t.assign();
  assert.equal((await t.flow.claim(10, 'dev-1')).holder, 'dev-1');
});

// Defect 2: claims in ineligible states.
test('claims are refused in every ineligible state without writing', async () => {
  const t = setup();
  const expectRefused = async (code) => {
    const before = [t.writes(), t.labels()];
    await assert.rejects(t.flow.claim(10, 'intruder'), refused(code));
    assert.deepEqual([t.writes(), t.labels()], before);
  };
  await expectRefused('NOT_ASSIGNED');
  await t.assign();
  await t.flow.claim(10, 'dev-1');
  await expectRefused('INELIGIBLE_STATE');
  await t.submit('dev-1', 0, sha(100));
  await expectRefused('INELIGIBLE_STATE');
  await t.qa(sha(100), 'pass');
  await expectRefused('INELIGIBLE_STATE');
  await t.review(sha(100), 'pass');
  await expectRefused('INELIGIBLE_STATE');

  const e = setup();
  await e.assign();
  await e.flow.escalate(10, 'lead-1', { note: 'stop' });
  await assert.rejects(e.flow.claim(10, 'dev-1'), refused('INELIGIBLE_STATE'));
});

test('hand-edited labels cannot make a ticket claimable', async () => {
  const t = setup();
  t.state.issues[10].labels.push('agent:queued');
  await assert.rejects(t.flow.claim(10, 'dev-1'), refused('NOT_ASSIGNED'));
  t.state.issues[10].labels = ['approved'];
  await t.toQa();
  t.state.issues[10].labels = ['approved', 'agent:changes-requested'];
  await assert.rejects(t.flow.claim(10, 'dev-2'), refused('INELIGIBLE_STATE'));
});

for (const extra of [[], ['agent:queued', 'agent:qa'], ['agent:queued', 'agent:in-progress'], ['agent:changes-requested'], ['agent:queued', 'agent:unknown']]) {
  test(`queued ticket with labels [${extra.join(', ')}] is refused`, async () => {
    const t = setup();
    await t.assign();
    t.state.issues[10].labels = ['approved', ...extra];
    await assert.rejects(t.flow.claim(10, 'dev-1'), refused('LABEL_MISMATCH'));
  });
}

test('unapproved, ambiguous, closed, and pull request targets are refused', async () => {
  const t = setup();
  addIssue(t.state, 11, ['proposed']);
  addIssue(t.state, 12, ['proposed', 'approved']);
  addIssue(t.state, 13);
  t.state.issues[13].state = 'closed';
  addPull(t.state, 60, 10, sha(5));
  await assert.rejects(t.assign(11), refused('NOT_APPROVED'));
  await assert.rejects(t.flow.claim(11, 'dev-1'), refused('NOT_APPROVED'));
  await assert.rejects(t.assign(12), refused('AMBIGUOUS_APPROVAL'));
  await assert.rejects(t.assign(13), refused('ISSUE_CLOSED'));
  await assert.rejects(t.flow.claim(60, 'dev-1'), refused('NOT_AN_ISSUE'));
  await t.assign();
  t.state.issues[10].labels = ['agent:queued'];
  await assert.rejects(t.flow.claim(10, 'dev-1'), refused('NOT_APPROVED'));
});

// Defect 3: substring matching of run IDs.
for (const other of ['run-1', 'run', '1', 'run-10x', 'RUN-10']) {
  test(`run ID "${other}" does not match holder "run-10"`, async () => {
    const t = setup();
    await t.assign();
    await t.flow.claim(10, 'run-10');
    addPull(t.state, 50, 10, sha(100));
    await assert.rejects(t.flow.claim(10, other), refused('INELIGIBLE_STATE'));
    await assert.rejects(t.flow.submit(10, other, { cycle: 0, pr: 50, sha: sha(100) }), refused('NOT_HOLDER'));
    await assert.rejects(t.flow.escalate(10, other, { note: 'x' }), refused('NOT_HOLDER'));
  });
}

test('malformed run IDs and issue numbers are rejected', async () => {
  const t = setup();
  for (const bad of ['', ' ', 'a b', 'a\nb', '-x', 'x'.repeat(129), undefined]) {
    await assert.rejects(t.flow.claim(10, bad), { code: 'BAD_INPUT' });
  }
  for (const bad of ['0', '1e3', '10/../11', '--repo', '']) await assert.rejects(t.flow.claim(bad, 'dev-1'), { code: 'BAD_INPUT' });
});

// Simultaneous duplicates.
for (const ids of [['run-10', 'run-1', 'run-2'], ['same', 'same', 'same']]) {
  test(`simultaneous claims have one winner (${ids.join(', ')})`, async () => {
    const t = setup();
    await t.assign();
    const before = t.writes();
    const reached = barrier(t, ids.length);
    const results = await Promise.allSettled(ids.map((id) => t.flow.claim(10, id)));
    assert.equal(reached(), ids.length);
    const won = results.filter((r) => r.status === 'fulfilled');
    assert.equal(won.length, 1);
    for (const r of results) if (r.status === 'rejected') assert.equal(r.reason.code, 'INELIGIBLE_STATE');
    assert.equal(t.writes(), before + 1);
    assert.equal((await t.ticket()).holder, won[0].value.holder);
    assert.deepEqual(t.labels(), ['agent:in-progress']);
  });
}

test('simultaneous assignments of one issue have one winner', async () => {
  const t = setup();
  barrier(t, 2);
  const results = await Promise.allSettled([t.assign(), t.assign()]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'ALREADY_ASSIGNED');
});

test('simultaneous assignments respect the concurrency cap and overlap', async () => {
  const t = setup();
  for (const n of [11, 12]) addIssue(t.state, n);
  barrier(t, 3);
  const results = await Promise.allSettled([10, 11, 12].map((n) => t.assign(n)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, config.maxConcurrentDevelopmentTickets);
  assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'CAP_REACHED');

  const o = setup();
  addIssue(o.state, 11);
  barrier(o, 2);
  const raced = await Promise.allSettled([o.assign(10, 'src/server'), o.assign(11, 'src/server/loyalty.ts')]);
  assert.equal(raced.find((r) => r.status === 'rejected').reason.code, 'OVERLAP');
  assert.equal((await o.assign(raced[0].status === 'rejected' ? 10 : 11, 'src/serverless.ts')).state, 'queued');
});

test('closed issues free their slot', async () => {
  const t = setup();
  for (const n of [11, 12]) addIssue(t.state, n);
  await t.assign(10);
  await t.assign(11);
  await assert.rejects(t.assign(12), refused('CAP_REACHED'));
  t.state.issues[10].state = 'closed';
  assert.equal((await t.assign(12)).state, 'queued');
});

// Stale locks.
const isAdd = (label) => (method, path, body) => method === 'POST' && path.endsWith('/labels') && body.labels.includes(label);

for (const [name, when, match] of [
  ['removing the queued label fails', 'before', (m) => m === 'DELETE'],
  ['adding the in-progress label fails', 'before', isAdd('agent:in-progress')],
  ['the in-progress label lands but reports an error', 'after', isAdd('agent:in-progress')],
]) {
  test(`no stale lock when ${name}`, async () => {
    const t = setup();
    await t.assign();
    let fired = false;
    t.hooks[when] = (...args) => { if (!fired && match(...args)) { fired = true; throw new Error('injected'); } };
    await assert.rejects(t.flow.claim(10, 'dev-1'), refused('CLAIM_ABORTED'));
    assert.deepEqual(t.labels(), ['agent:queued']);
    assert.equal((await t.ticket()).holder, null);
    assert.equal((await t.flow.claim(10, 'dev-2')).holder, 'dev-2');
  });
}

test('a failed correction claim returns to the same correction cycle', async () => {
  const t = setup();
  await t.toQa();
  await t.qa(sha(100), 'fail');
  let fired = false;
  t.hooks.before = (...args) => { if (!fired && isAdd('agent:in-progress')(...args)) { fired = true; throw new Error('injected'); } };
  await assert.rejects(t.flow.claim(10, 'dev-2'), refused('CLAIM_ABORTED'));
  assert.deepEqual(t.labels(), ['agent:changes-requested']);
  assert.equal((await t.flow.claim(10, 'dev-3')).cycle, 1);
});

test('approval withdrawn during a claim rolls the claim back', async () => {
  const t = setup();
  await t.assign();
  t.hooks.after = (...args) => {
    if (isAdd('agent:in-progress')(...args)) t.state.issues[10].labels = t.state.issues[10].labels.filter((l) => l !== 'approved');
  };
  await assert.rejects(t.flow.claim(10, 'dev-1'), refused('CLAIM_ABORTED'));
  assert.equal((await t.ticket()).state, 'queued');
  assert.deepEqual(t.labels(), ['agent:queued']);
});

test('a failed assignment leaves no lock', async () => {
  const t = setup();
  let fired = false;
  t.hooks.before = (...args) => { if (!fired && isAdd('agent:queued')(...args)) { fired = true; throw new Error('injected'); } };
  await assert.rejects(t.assign(), refused('CLAIM_ABORTED'));
  assert.deepEqual(t.labels(), []);
  assert.equal((await t.assign()).state, 'queued');
});

test('repeated claim aborts escalate instead of retriggering forever', async () => {
  const t = setup();
  await t.assign();
  t.hooks.before = (...args) => { if (isAdd('agent:in-progress')(...args)) throw new Error('injected'); };
  for (let i = 0; i <= config.maxClaimAborts; i += 1) await assert.rejects(t.flow.claim(10, `dev-${i}`), refused('CLAIM_ABORTED'));
  assert.equal((await t.ticket()).state, 'escalated');
  assert.deepEqual(t.labels(), ['agent:blocked', 'agent:needs-owner']);
});

test('an ambiguous ledger write is resolved by its nonce', async () => {
  const t = setup();
  await t.assign();
  t.hooks.after = (method, path) => { if (method === 'POST' && path.endsWith('git/refs')) throw new Error('socket hang up'); };
  assert.equal((await t.flow.claim(10, 'dev-1')).holder, 'dev-1');
});

test('a rejected ledger write leaves the ticket untouched', async () => {
  const t = setup();
  await t.assign();
  t.hooks.before = (method, path) => { if (method === 'POST' && path.endsWith('git/refs')) throw new Error('HTTP 403'); };
  await assert.rejects(t.flow.claim(10, 'dev-1'), /403/);
  assert.deepEqual(t.labels(), ['agent:queued']);
  assert.equal((await t.ticket()).state, 'queued');
});

test('a ledger write with an unknown outcome is rolled back', async () => {
  const t = setup();
  await t.assign();
  let fired = false;
  const flow = createWorkflow({
    ...t.backend,
    appendEntry: async (seq, entry) => {
      const written = await t.backend.appendEntry(seq, entry);
      if (!fired) { fired = true; throw new Error('outcome unknown'); }
      return written;
    },
  }, config);
  await assert.rejects(flow.claim(10, 'dev-1'), refused('CLAIM_ABORTED'));
  assert.equal((await t.ticket()).holder, null);
  assert.deepEqual(t.labels(), ['agent:queued']);
  assert.equal((await t.flow.claim(10, 'dev-2')).holder, 'dev-2');
});

test('a transient cleanup failure is retried', async () => {
  const t = setup();
  await t.assign();
  let failures = 0;
  t.hooks.before = (...args) => {
    if (failures < 2 && (isAdd('agent:in-progress')(...args) || isAdd('agent:queued')(...args))) { failures += 1; throw new Error('injected'); }
  };
  await assert.rejects(t.flow.claim(10, 'dev-1'), refused('CLAIM_ABORTED'));
  assert.equal(failures, 2);
  assert.deepEqual(t.labels(), ['agent:queued']);
});

/** Fails one label add, then lets the next rollback write land without confirming it. */
function unconfirmedRollback(t, label, afterLanding) {
  let armed = true;
  t.hooks.before = (...args) => { if (armed && isAdd(label)(...args)) { armed = false; throw new Error('injected'); } };
  return createWorkflow({
    ...t.backend,
    appendEntry: async (seq, entry) => {
      const written = await t.backend.appendEntry(seq, entry);
      if (written && entry.event.type === 'rollback') {
        await afterLanding?.();
        throw new Error('outcome unknown');
      }
      return written;
    },
  }, config);
}

test('a rollback that landed without confirmation is recognized on retry', async () => {
  const t = setup();
  await t.assign();
  const before = t.writes();
  const flow = unconfirmedRollback(t, 'agent:in-progress');
  await assert.rejects(flow.claim(10, 'dev-1'), refused('CLAIM_ABORTED'));
  assert.equal(t.writes(), before + 2);
  assert.equal((await t.ticket()).aborts, 1);
  assert.deepEqual(t.labels(), ['agent:queued']);
  const claimed = await t.flow.claim(10, 'dev-2');
  assert.equal(claimed.holder, 'dev-2');
  assert.equal('abortedLockId' in claimed, false);
});

test('an unconfirmed rollback is recognized after another run takes the ticket', async () => {
  const t = setup();
  const flow = unconfirmedRollback(t, 'agent:queued', () => t.assign());
  await assert.rejects(flow.assign(10, 'lead-0', { files: 'src/f10.ts' }), refused('CLAIM_ABORTED'));
  assert.equal((await t.ticket()).assignedBy, 'lead-1');
  assert.deepEqual(t.labels(), ['agent:queued']);

  const again = unconfirmedRollback(t, 'agent:in-progress', async () => { await t.flow.sync(10); await t.flow.claim(10, 'dev-2'); });
  await assert.rejects(again.claim(10, 'dev-1'), refused('CLAIM_ABORTED'));
  assert.equal((await t.ticket()).holder, 'dev-2');
  assert.deepEqual(t.labels(), ['agent:in-progress']);
});

test('an unconfirmed rollback that escalates still notifies the owner', async () => {
  const t = setup();
  await t.assign();
  for (let i = 0; i <= config.maxClaimAborts; i += 1) {
    await assert.rejects(unconfirmedRollback(t, 'agent:in-progress').claim(10, `dev-${i}`), refused('CLAIM_ABORTED'));
  }
  assert.equal((await t.ticket()).state, 'escalated');
  assert.deepEqual(t.labels(), ['agent:blocked', 'agent:needs-owner']);
  assert.deepEqual(t.state.issues[10].assignees, [config.owner]);
});

test('a rollback retry still reports a lock taken by someone else', async () => {
  const t = setup();
  await t.assign();
  let armed = true;
  t.hooks.before = (...args) => { if (armed && isAdd('agent:in-progress')(...args)) { armed = false; throw new Error('injected'); } };
  const flow = createWorkflow({
    ...t.backend,
    appendEntry: async (seq, entry) => {
      if (entry.event.type !== 'rollback') return t.backend.appendEntry(seq, entry);
      await t.flow.escalate(10, 'dev-1', { note: 'stop' });
      throw new Error('outcome unknown');
    },
  }, config);
  await assert.rejects(flow.claim(10, 'dev-1'), (error) => error.code === 'ROLLBACK_FAILED' && /no longer held/.test(error.message));
  assert.equal((await t.ticket()).state, 'escalated');
});

test('the assignment scope reaches the claiming run', async () => {
  const t = setup();
  t.hooks.before = (method, path) => { if (path.endsWith('/comments')) throw new Error('injected'); };
  await assert.rejects(t.flow.assign(10, 'lead-1', { files: 'README.md', note: 'scope text' }), refused('CLAIM_ABORTED'));
  assert.deepEqual(t.labels(), []);
  t.hooks.before = null;
  await t.flow.assign(10, 'lead-1', { files: 'README.md', note: 'scope text' });
  assert.match(t.state.comments[0].body, /scope text/);
  assert.equal((await t.flow.claim(10, 'dev-1')).scope, 'scope text');
});

test('the owner is notified even when escalation labels fail', async () => {
  const t = setup();
  await t.assign();
  t.hooks.before = (...args) => { if (isAdd('agent:blocked')(...args)) throw new Error('down'); };
  await assert.rejects(t.flow.escalate(10, 'lead-1', { note: 'stop' }), { code: 'SYNC_REQUIRED', exitCode: 3 });
  assert.deepEqual(t.state.issues[10].assignees, [config.owner]);
  assert.ok(t.state.comments.some((c) => c.body.startsWith(`@${config.owner}`)));
});

test('contention retries are bounded', async () => {
  const t = setup();
  await t.assign();
  let attempts = 0;
  const flow = createWorkflow({ ...t.backend, appendEntry: async () => { attempts += 1; return false; } }, config);
  await assert.rejects(flow.claim(10, 'dev-1'), refused('CONTENDED'));
  assert.equal(attempts, config.maxLedgerAttempts);
});

test('failed cleanup and failed label sync are reported, and sync repairs labels', async () => {
  const t = setup();
  await t.assign();
  t.hooks.before = (method, path) => { if (method === 'POST' && path.endsWith('/labels')) throw new Error('down'); };
  await assert.rejects(t.flow.claim(10, 'dev-1'), { code: 'ROLLBACK_FAILED', exitCode: 3 });
  t.hooks.before = null;
  assert.equal((await t.flow.sync(10)).state, 'queued');
  await t.flow.claim(10, 'dev-1');
  addPull(t.state, 50, 10, sha(100));
  t.hooks.before = (...args) => { if (isAdd('agent:qa')(...args)) throw new Error('down'); };
  await assert.rejects(t.flow.submit(10, 'dev-1', { cycle: 0, pr: 50, sha: sha(100) }), { code: 'SYNC_REQUIRED', exitCode: 3 });
  t.hooks.before = null;
  assert.equal((await t.flow.status(10)).inSync, false);
  assert.equal((await t.flow.sync(10)).inSync, true);
  assert.deepEqual(t.labels(), ['agent:qa']);
});

// Correction limit.
test('exactly two correction cycles are allowed, then the owner is notified', async () => {
  const t = setup();
  await t.toQa();
  assert.equal((await t.qa(sha(100), 'fail')).cycle, 1);
  await t.flow.claim(10, 'dev-2');
  await t.submit('dev-2', 1, sha(101));
  await t.qa(sha(101), 'pass');
  const second = await t.review(sha(101), 'fail');
  assert.equal(second.state, 'changesRequested');
  assert.equal(second.cycle, 2);
  await t.flow.claim(10, 'dev-3');
  await t.submit('dev-3', 2, sha(102));
  const final = await t.qa(sha(102), 'fail');
  assert.equal(final.state, 'escalated');
  assert.equal(final.cycle, 2);
  assert.deepEqual(t.labels(), ['agent:blocked', 'agent:needs-owner']);
  assert.deepEqual(t.state.issues[10].assignees, [config.owner]);
  assert.ok(t.state.comments.some((c) => c.number === 10 && c.body.startsWith(`@${config.owner}`)));
  await assert.rejects(t.flow.claim(10, 'dev-4'), refused('INELIGIBLE_STATE'));
  await assert.rejects(t.assign(), refused('ALREADY_ASSIGNED'));
});

test('work can still pass in the second correction cycle', async () => {
  const t = setup();
  await t.toQa();
  for (const cycle of [1, 2]) {
    await t.qa(sha(99 + cycle), 'fail');
    await t.flow.claim(10, `dev-c${cycle}`);
    await t.submit(`dev-c${cycle}`, cycle, sha(100 + cycle));
  }
  await t.qa(sha(102), 'pass');
  const done = await t.review(sha(102), 'pass');
  assert.equal(done.state, 'readyForOwner');
  assert.equal(done.cycle, 2);
});

test('a ledger cycle beyond the limit cannot be claimed', async () => {
  const t = setup();
  await t.toQa();
  await t.qa(sha(100), 'fail');
  const ledger = await t.backend.readLedger();
  ledger.tickets[10].cycle = 3;
  await t.backend.appendEntry(ledger.seq + 1, { nonce: 'x', tickets: ledger.tickets });
  await assert.rejects(t.flow.claim(10, 'dev-2'), refused('CYCLE_LIMIT'));
});

test('configuration cannot raise the correction limit or widen claimable states', () => {
  assert.equal(config.maxCorrectionCycles, 2);
  assert.throws(() => validateConfig({ ...config, maxCorrectionCycles: 3 }), { code: 'BAD_CONFIG' });
  assert.throws(() => validateConfig({ ...config, claimableStates: ['qa'] }), { code: 'BAD_CONFIG' });
});

test('corrections need a new commit on the same pull request', async () => {
  const t = setup();
  await t.toQa();
  await t.qa(sha(100), 'fail');
  await t.flow.claim(10, 'dev-2');
  await assert.rejects(t.flow.submit(10, 'dev-2', { cycle: 1, pr: 50, sha: sha(100) }), refused('NO_NEW_COMMIT'));
  addPull(t.state, 51, 10, sha(101));
  await assert.rejects(t.flow.submit(10, 'dev-2', { cycle: 1, pr: 51, sha: sha(101) }), refused('BAD_PULL_REQUEST'));
});

test('submissions must be draft pull requests from this ticket branch', async () => {
  const t = setup();
  await t.assign();
  await t.flow.claim(10, 'dev-1');
  const submit = () => t.flow.submit(10, 'dev-1', { cycle: 0, pr: 50, sha: sha(100) });
  addPull(t.state, 50, 10, sha(100), { draft: false });
  await assert.rejects(submit(), refused('NOT_DRAFT'));
  addPull(t.state, 50, 100, sha(100));
  await assert.rejects(submit(), refused('BAD_PULL_REQUEST'));
  addPull(t.state, 50, 10, sha(100), { baseRef: 'other' });
  await assert.rejects(submit(), refused('BAD_PULL_REQUEST'));
  addPull(t.state, 50, 10, sha(999));
  await assert.rejects(submit(), refused('STALE_COMMIT'));
});

// QA gate and latest commit.
test('review requires passing QA and each stage runs once, independently', async () => {
  const t = setup();
  await t.toQa();
  await assert.rejects(t.flow.startReview(10, 'rev-1'), refused('INELIGIBLE_STATE'));
  await assert.rejects(t.flow.startQa(10, 'dev-1'), refused('NOT_INDEPENDENT'));
  await assert.rejects(t.flow.recordQa(10, 'qa-1', { sha: sha(100), result: 'pass' }), refused('NOT_HOLDER'));
  await t.flow.startQa(10, 'qa-1');
  await assert.rejects(t.flow.startQa(10, 'qa-2'), refused('ALREADY_STARTED'));
  await assert.rejects(t.flow.recordQa(10, 'qa-1', { sha: sha(100), result: 'fail' }), { code: 'BAD_INPUT' });
  await t.flow.recordQa(10, 'qa-1', { sha: sha(100), result: 'pass' });
  await assert.rejects(t.flow.startReview(10, 'qa-1'), refused('NOT_INDEPENDENT'));
});

test('QA and review results are refused once the head commit moves', async () => {
  const t = setup();
  await t.toQa();
  await t.flow.startQa(10, 'qa-1');
  t.state.pulls[50].headSha = sha(200);
  await assert.rejects(t.flow.recordQa(10, 'qa-1', { sha: sha(100), result: 'pass' }), refused('STALE_COMMIT'));
  await assert.rejects(t.flow.recordQa(10, 'qa-1', { sha: sha(200), result: 'pass' }), refused('STALE_COMMIT'));
  t.state.pulls[50].headSha = sha(100);
  await t.flow.recordQa(10, 'qa-1', { sha: sha(100), result: 'pass' });
  t.state.pulls[50].headSha = sha(200);
  await assert.rejects(t.flow.startReview(10, 'rev-1'), refused('STALE_COMMIT'));
  t.state.pulls[50].headSha = sha(100);
  await t.flow.startReview(10, 'rev-1');
  t.state.pulls[50].headSha = sha(200);
  await assert.rejects(t.flow.recordReview(10, 'rev-1', { sha: sha(100), result: 'pass' }), refused('STALE_COMMIT'));
  assert.equal((await t.flow.escalate(10, 'rev-1', { note: 'head moved' })).state, 'escalated');
});

// End-to-end through the shipped CLIs.
function cli(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-workflow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'state.json');
  const fake = fileURLToPath(new URL('./fixtures/fakeGh.mjs', import.meta.url));
  writeFileSync(join(dir, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
  chmodSync(join(dir, 'gh'), 0o755);
  const note = join(dir, 'note.md');
  writeFileSync(note, 'Synthetic acceptance check failed.');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const run = (script, ...args) => new Promise((resolve) => {
    const child = spawn(process.execPath, [join(root, 'scripts', script), ...args.map(String)], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_GH_STATE: file },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, err, data: code === 0 ? JSON.parse(out) : null }));
  });
  const read = () => JSON.parse(readFileSync(file, 'utf8'));
  const edit = (fn) => { const s = read(); fn(s); writeFileSync(file, JSON.stringify(s)); };
  writeFileSync(file, JSON.stringify(emptyState()));
  return { run, read, edit, note, wf: (...a) => run('agent-workflow.mjs', ...a), claim: (...a) => run('claim-agent-ticket.mjs', ...a) };
}

test('simulated lifecycle: concurrent claims, failed QA, reassignment, review', async (t) => {
  const c = cli(t);
  const ok = async (step, pending) => {
    const r = await pending;
    assert.equal(r.code, 0, `${step}: ${r.err}`);
    t.diagnostic(`${step} -> ${r.data.state} (cycle ${r.data.cycle})`);
    return r.data;
  };
  c.edit((s) => addIssue(s, 7, ['proposed']));
  assert.equal((await c.claim(7)).code, 1);
  const denied = await c.claim(7, 'dev-a');
  assert.equal(denied.code, 2);
  assert.match(denied.err, /NOT_APPROVED/);
  c.edit((s) => { s.issues[7].labels = ['approved']; });

  await ok('assign', c.wf('assign', 7, 'lead', '--files', 'README.md'));
  const race = await Promise.all([c.claim(7, 'dev-a'), c.claim(7, 'dev-ab')]);
  assert.deepEqual(race.map((r) => r.code).sort(), [0, 2]);
  const winner = race.find((r) => r.code === 0).data.holder;
  t.diagnostic(`concurrent claims -> one winner (${winner})`);

  c.edit((s) => addPull(s, 8, 7, sha(1)));
  await ok('submit', c.wf('submit', 7, winner, '--cycle', 0, '--pr', 8, '--sha', sha(1)));
  assert.match((await c.claim(7, 'dev-b')).err, /INELIGIBLE_STATE/);
  await ok('start QA', c.wf('start-qa', 7, 'qa-a'));
  await ok('QA fail', c.wf('qa', 7, 'qa-a', '--sha', sha(1), '--result', 'fail', '--note-file', c.note));

  const again = await ok('reassign', c.claim(7, 'dev-b'));
  assert.equal(again.cycle, 1);
  assert.match(again.lastFailure.note, /Synthetic/);
  c.edit((s) => { s.pulls[8].headSha = sha(2); });
  await ok('resubmit', c.wf('submit', 7, 'dev-b', '--cycle', 1, '--pr', 8, '--sha', sha(2)));
  await ok('start QA', c.wf('start-qa', 7, 'qa-b'));
  await ok('QA pass', c.wf('qa', 7, 'qa-b', '--sha', sha(2), '--result', 'pass'));
  await ok('start review', c.wf('start-review', 7, 'rev-a'));
  const done = await ok('review pass', c.wf('review', 7, 'rev-a', '--sha', sha(2), '--result', 'pass'));
  assert.equal(done.state, 'readyForOwner');
  assert.equal(done.reviewedSha, sha(2));

  const state = c.read();
  assert.deepEqual(state.issues[7].labels, ['approved', 'agent:ready-for-owner']);
  assert.deepEqual(state.events.map((e) => e.added), [
    'agent:queued', 'agent:in-progress', 'agent:qa', 'agent:changes-requested',
    'agent:in-progress', 'agent:qa', 'agent:review', 'agent:ready-for-owner',
  ]);
  for (const e of state.events) assert.equal(e.labels.filter((l) => l.startsWith('agent:')).length, 1);
  assert.equal(state.pulls[8].draft, true);
});

test('workflow notes refuse credential files and environment dumps', async (t) => {
  const c = cli(t);
  c.edit((s) => addIssue(s, 7, ['approved']));
  const assigned = await c.wf('assign', 7, 'lead', '--files', 'README.md');
  assert.equal(assigned.code, 0, assigned.err);
  const claimed = await c.wf('claim', 7, 'dev-a');
  assert.equal(claimed.code, 0, claimed.err);
  const npmrc = join(c.note, '..', '.npmrc');
  writeFileSync(npmrc, '//registry.npmjs.org/:_authToken=synthetic-token\n');
  const refusedNpm = await c.wf('escalate', 7, 'dev-a', '--note-file', npmrc);
  assert.equal(refusedNpm.code, 1);
  assert.match(refusedNpm.err, /SECRET_NOTE/);
  const environ = join(c.note, '..', 'environ');
  writeFileSync(environ, 'PATH=/bin\0GH_TOKEN=synthetic-token\0');
  const refusedEnv = await c.wf('escalate', 7, 'dev-a', '--note-file', environ);
  assert.equal(refusedEnv.code, 1);
  assert.match(refusedEnv.err, /SECRET_NOTE/);
  const dumped = join(c.note, '..', 'env.txt');
  writeFileSync(dumped, 'PATH=/bin\nGH_TOKEN=synthetic-token\n');
  const refusedDump = await c.wf('escalate', 7, 'dev-a', '--note-file', dumped);
  assert.equal(refusedDump.code, 1);
  assert.match(refusedDump.err, /SECRET_NOTE/);
  const exported = join(c.note, '..', 'export.txt');
  writeFileSync(exported, 'PATH=/bin\ndeclare -x GITHUB_TOKEN=synthetic-token\n');
  const refusedExport = await c.wf('escalate', 7, 'dev-a', '--note-file', exported);
  assert.equal(refusedExport.code, 1);
  assert.match(refusedExport.err, /SECRET_NOTE/);
  const other = join(c.note, '..', 'other.txt');
  writeFileSync(other, 'PATH=/bin\nFIREBASE_TOKEN=synthetic-token\n');
  const refusedOther = await c.wf('escalate', 7, 'dev-a', '--note-file', other);
  assert.equal(refusedOther.code, 1);
  assert.match(refusedOther.err, /SECRET_NOTE/);
  for (const [name, body] of [
    ['secret-key.txt', 'SECRET_KEY=synthetic-token\n'],
    ['aws-secret.txt', 'AWS_SECRET_ACCESS_KEY=synthetic-token\n'],
    ['private-pem.txt', 'PRIVATE_KEY_PEM=synthetic-token\n'],
    ['api-keys.txt', 'API_KEYS=synthetic-token\n'],
  ]) {
    const file = join(c.note, '..', name);
    writeFileSync(file, body);
    const refused = await c.wf('escalate', 7, 'dev-a', '--note-file', file);
    assert.equal(refused.code, 1, name);
    assert.match(refused.err, /SECRET_NOTE/);
  }
  const configNote = join(c.note, '..', 'config-note.txt');
  writeFileSync(configNote, 'maxTokens=128\nPASSWORD_RESET=enabled\n');
  const ordinary = await c.wf('escalate', 7, 'dev-a', '--note-file', configNote);
  assert.equal(ordinary.code, 0, ordinary.err);
  assert.equal(c.read().issues[7].comments?.some?.((comment) => /synthetic-token/.test(comment.body ?? comment)) ?? false, false);
});
