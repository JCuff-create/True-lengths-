/**
 * State machine for the autonomous development workflow.
 *
 * The source of truth is an append-only ledger. Each entry has a sequence
 * number, and `backend.appendEntry(seq, entry)` succeeds for exactly one
 * writer. Every transition reads the latest entry, validates, and appends the
 * next one, so concurrent claims, assignments, and results cannot both win.
 * GitHub labels mirror the ledger and are what automation triggers observe.
 *
 * Backend contract (all methods async):
 *   readLedger()               -> { seq, tickets } (seq 0 and {} when empty)
 *   appendEntry(seq, entry)    -> true if written, false if seq is taken
 *   getIssue(number)           -> { state: 'open'|'closed', labels: string[], isPullRequest }
 *   getPullRequest(number)     -> { state, isDraft, headSha, headRef, baseRef, sameRepo }
 *   addLabels(number, labels)
 *   removeLabel(number, label)
 *   comment(number, body)
 *   assignOwner(number, login)
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const EXIT_REFUSED = 2;
export const EXIT_ATTENTION = 3;

const ACTIVE_STATES = new Set(['queued', 'inProgress', 'qa', 'review', 'changesRequested']);
const CLAIMABLE = ['queued', 'changesRequested'];
const HARD_MAX_CORRECTIONS = 2;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA = /^[0-9a-f]{40}$/;

export class WorkflowError extends Error {
  constructor(code, message, exitCode = EXIT_REFUSED) {
    super(message);
    this.code = code;
    this.exitCode = exitCode;
  }
}

const refuse = (code, message) => { throw new WorkflowError(code, message); };

export function loadConfig() {
  return validateConfig(JSON.parse(readFileSync(new URL('../.cursor/workflow/limits.json', import.meta.url), 'utf8')));
}

export function validateConfig(config) {
  const { maxCorrectionCycles, maxConcurrentDevelopmentTickets, maxLedgerAttempts } = config;
  if (!Number.isInteger(maxCorrectionCycles) || maxCorrectionCycles < 0 || maxCorrectionCycles > HARD_MAX_CORRECTIONS) {
    throw new WorkflowError('BAD_CONFIG', `maxCorrectionCycles must be an integer from 0 to ${HARD_MAX_CORRECTIONS}.`, 1);
  }
  for (const value of [maxConcurrentDevelopmentTickets, maxLedgerAttempts, config.maxClaimAborts]) {
    if (!Number.isInteger(value) || value < 1) throw new WorkflowError('BAD_CONFIG', 'Workflow limits must be positive integers.', 1);
  }
  const claimable = config.claimableStates;
  if (!Array.isArray(claimable) || !claimable.length || claimable.some((state) => !CLAIMABLE.includes(state))) {
    throw new WorkflowError('BAD_CONFIG', `claimableStates may only contain ${CLAIMABLE.join(', ')}.`, 1);
  }
  return config;
}

export function parseIssue(value) {
  const text = String(value ?? '');
  if (!/^[1-9][0-9]{0,8}$/.test(text)) throw new WorkflowError('BAD_INPUT', `Invalid issue or pull request number: ${text}`, 1);
  return Number(text);
}

export function parseRunId(value) {
  if (typeof value !== 'string' || !RUN_ID.test(value)) {
    throw new WorkflowError('BAD_INPUT', 'Run ID must be 1-128 characters of letters, digits, ".", "_", ":" or "-".', 1);
  }
  return value;
}

function parseSha(value) {
  if (typeof value !== 'string' || !SHA.test(value)) throw new WorkflowError('BAD_INPUT', 'A full 40-character lowercase commit SHA is required.', 1);
  return value;
}

function parseFiles(files) {
  const list = (Array.isArray(files) ? files : String(files ?? '').split(',')).map((file) => String(file).trim()).filter(Boolean);
  if (!list.length) throw new WorkflowError('BAD_INPUT', 'At least one in-scope file or directory is required.', 1);
  return [...new Set(list.map((file) => {
    const clean = file.replace(/^\.\//, '').replace(/\/+$/, '');
    if (!clean || clean.startsWith('/') || /[*?\\]/.test(clean) || clean.split('/').some((part) => part === '..' || part === '.' || part === '')) {
      throw new WorkflowError('BAD_INPUT', `Invalid repository path: ${file}`, 1);
    }
    return clean;
  }))].sort();
}

export function pathsOverlap(a, b) {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function labelsFor(config, state) {
  if (state === 'escalated') return [config.labels.blocked, config.labels.needsOwner];
  return state ? [config.labels[state]] : [];
}

const workflowLabels = (issue) => issue.labels.filter((label) => label.startsWith('agent:')).sort();
const sameLabels = (a, b) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

export function createWorkflow(backend, config, { newNonce = randomUUID, now = () => new Date().toISOString() } = {}) {
  validateConfig(config);

  async function loadIssue(number) {
    const issue = await backend.getIssue(number);
    if (issue.isPullRequest) refuse('NOT_AN_ISSUE', `#${number} is a pull request.`);
    if (issue.state !== 'open') refuse('ISSUE_CLOSED', `Issue #${number} is not open.`);
    return issue;
  }

  function requireApproval(number, issue) {
    if (!issue.labels.includes(config.approvedLabel)) refuse('NOT_APPROVED', `Issue #${number} is not approved.`);
    if (issue.labels.includes(config.proposedLabel)) {
      refuse('AMBIGUOUS_APPROVAL', `Issue #${number} has both "${config.proposedLabel}" and "${config.approvedLabel}".`);
    }
  }

  function requireLabels(number, issue, state) {
    const actual = workflowLabels(issue);
    const expected = labelsFor(config, state);
    if (!sameLabels(actual, expected)) {
      refuse('LABEL_MISMATCH', `Issue #${number} labels [${actual.join(', ')}] do not match expected [${expected.join(', ')}].`);
    }
  }

  function requireState(number, ticket, allowed) {
    if (!ticket) refuse('NOT_ASSIGNED', `Issue #${number} has not been assigned.`);
    if (!allowed.includes(ticket.state)) {
      refuse('INELIGIBLE_STATE', `Issue #${number} is in state "${ticket.state}"; expected ${allowed.join(' or ')}.`);
    }
  }

  function requireHolder(number, ticket, runId) {
    if (typeof ticket.holder !== 'string' || ticket.holder !== runId) {
      refuse('NOT_HOLDER', `Run ${runId} does not hold issue #${number} in cycle ${ticket.cycle}.`);
    }
  }

  async function loadPullRequest(number, pr) {
    const pull = await backend.getPullRequest(pr);
    if (pull.state !== 'open' || !pull.isDraft) refuse('NOT_DRAFT', `Pull request #${pr} must be an open draft.`);
    if (!pull.sameRepo || pull.baseRef !== config.baseBranch) refuse('BAD_PULL_REQUEST', `Pull request #${pr} must target ${config.baseBranch} from this repository.`);
    const prefix = `agent/issue-${number}-`;
    if (!pull.headRef.startsWith(prefix) || pull.headRef.length === prefix.length) {
      refuse('BAD_PULL_REQUEST', `Pull request #${pr} branch must start with ${prefix}.`);
    }
    return pull;
  }

  async function requireHead(number, ticket, sha) {
    if (sha !== ticket.sha) refuse('STALE_COMMIT', `Commit ${sha} is not the submitted commit ${ticket.sha} for cycle ${ticket.cycle}.`);
    const pull = await loadPullRequest(number, ticket.pr);
    if (pull.headSha !== sha) refuse('STALE_COMMIT', `Pull request #${ticket.pr} moved to ${pull.headSha}; ${sha} is stale.`);
  }

  /** Compare-and-swap loop. `decide` returns the next ticket or throws without writing. */
  async function transition(number, event, decide) {
    for (let attempt = 0; attempt < config.maxLedgerAttempts; attempt += 1) {
      const ledger = await backend.readLedger();
      const previous = ledger.tickets[number];
      const next = await decide(previous, ledger.tickets);
      const entry = {
        nonce: newNonce(),
        at: now(),
        event: { issue: number, ...event, from: previous?.state ?? null, to: next.state, cycle: next.cycle },
        tickets: { ...ledger.tickets, [number]: next },
      };
      try {
        if (await backend.appendEntry(ledger.seq + 1, entry)) return { previous, next, seq: ledger.seq + 1 };
      } catch (error) {
        // The outcome is unknown; callers that take locks need the prior state.
        error.attempted = { previous, next, seq: ledger.seq + 1 };
        throw error;
      }
    }
    return refuse('CONTENDED', `Issue #${number}: too many concurrent workflow updates.`);
  }

  /** Mirror the latest ledger state onto labels, re-checking for concurrent updates. */
  async function project(number) {
    for (let attempt = 0; attempt < config.maxLedgerAttempts; attempt += 1) {
      const state = (await backend.readLedger()).tickets[number]?.state;
      const expected = labelsFor(config, state);
      const actual = workflowLabels(await backend.getIssue(number));
      // Remove first so a trigger fired by the new label never sees two states.
      for (const label of actual) if (!expected.includes(label)) await backend.removeLabel(number, label);
      const missing = expected.filter((label) => !actual.includes(label));
      if (missing.length) await backend.addLabels(number, missing);

      const after = workflowLabels(await backend.getIssue(number));
      const latest = (await backend.readLedger()).tickets[number]?.state;
      if (latest === state && sameLabels(after, expected)) return;
    }
    throw new Error(`Could not synchronize labels for issue #${number}.`);
  }

  async function projectOrAttention(number) {
    try {
      await project(number);
    } catch (error) {
      throw new WorkflowError('SYNC_REQUIRED', `State was recorded but labels were not updated (${error.message}). Run: node scripts/agent-workflow.mjs sync ${number}`, EXIT_ATTENTION);
    }
  }

  /** Undo an acquisition whose label update failed, restoring the prior state. */
  async function rollback(number, previous, lockId, cause) {
    const aborts = (previous?.aborts ?? 0) + 1;
    let unconfirmed = null;
    const landed = new Error('Rollback already recorded.');
    const undo = (ticket) => {
      // An earlier attempt can land even though its confirmation failed.
      if (unconfirmed && ticket?.abortedLockId === lockId) throw landed;
      if (ticket?.lockId !== lockId) refuse('LOCK_LOST', 'Lock is no longer held.');
      // Restoring a trigger label restarts an agent, so repeated aborts escalate.
      if (aborts > config.maxClaimAborts) {
        return { ...ticket, state: 'escalated', holder: null, lockId: null, aborts, abortedLockId: lockId, reason: 'Repeated claim failures' };
      }
      return { ...(previous ?? { state: null, cycle: 0 }), aborts, abortedLockId: lockId };
    };
    const record = async () => {
      try {
        return await transition(number, { type: 'rollback', reason: String(cause.message).slice(0, 200) }, undo);
      } catch (error) {
        if (error === landed) return unconfirmed;
        if (error.attempted) unconfirmed = error.attempted;
        throw error;
      }
    };
    let result;
    try {
      result = await retryOnce(record);
      await retryOnce(() => project(number));
    } catch (error) {
      throw cleanupFailed(number, cause, error);
    }
    if (result.next.state === 'escalated') {
      await finish(number, result, 'Repeated claim failures; escalated to owner', String(cause.message));
      throw new WorkflowError('CLAIM_ABORTED', `Claim on issue #${number} failed repeatedly and was escalated: ${cause.message}`);
    }
    throw new WorkflowError('CLAIM_ABORTED', `Claim on issue #${number} was rolled back: ${cause.message}`);
  }

  async function retryOnce(action) {
    try {
      return await action();
    } catch (error) {
      if (error instanceof WorkflowError) throw error;
      return action();
    }
  }

  function cleanupFailed(number, cause, error) {
    return new WorkflowError('ROLLBACK_FAILED', `Claim failed (${cause.message}) and cleanup failed (${error.message}). Inspect with: node scripts/agent-workflow.mjs status ${number}`, EXIT_ATTENTION);
  }

  async function acquire(number, event, decide, prepare) {
    const lockId = newNonce();
    let result;
    try {
      result = await transition(number, event, async (ticket, tickets) => ({ ...(await decide(ticket, tickets)), lockId }));
    } catch (error) {
      if (!error.attempted) throw error;
      let held;
      try {
        held = (await retryOnce(() => backend.readLedger())).tickets[number]?.lockId === lockId;
      } catch (readError) {
        throw cleanupFailed(number, error, readError);
      }
      if (held) await rollback(number, error.attempted.previous, lockId, error);
      throw error;
    }
    try {
      if (prepare) await prepare(result);
      await project(number);
      const issue = await loadIssue(number);
      requireApproval(number, issue);
    } catch (error) {
      await rollback(number, result.previous, lockId, error);
    }
    return result;
  }

  async function notify(number, body, warnings) {
    try {
      await backend.comment(number, body);
    } catch (error) {
      warnings.push(`Comment on #${number} failed: ${error.message}`);
    }
  }

  async function finish(number, result, summary, note, { onPullRequest = false } = {}) {
    let syncError;
    try {
      await projectOrAttention(number);
    } catch (error) {
      // Still notify, because a later sync only repairs labels.
      syncError = error;
    }
    const warnings = [];
    const ticket = result.next;
    const cycle = result.previous?.cycle ?? ticket.cycle;
    const header = `**${summary}** (correction cycle ${cycle} of ${config.maxCorrectionCycles}${ticket.sha ? `, commit ${ticket.sha}` : ''})`;
    const body = note ? `${header}\n\n${note}` : header;
    if (ticket.state === 'escalated') {
      await notify(number, `@${config.owner} ${body}\n\nAutomated work on this ticket has stopped. The owner must decide the next step.`, warnings);
      try {
        await backend.assignOwner(number, config.owner);
      } catch (error) {
        warnings.push(`Assigning ${config.owner} failed: ${error.message}`);
      }
    } else if (note || onPullRequest) {
      await notify(number, body, warnings);
    }
    if (onPullRequest && ticket.pr) await notify(ticket.pr, body, warnings);
    if (syncError) {
      if (warnings.length) syncError.message += ` ${warnings.join(' ')}`;
      throw syncError;
    }
    return describe(number, ticket, warnings);
  }

  function describe(number, ticket, warnings = []) {
    const out = { issue: number, ...(ticket ?? { state: null }) };
    delete out.lockId;
    delete out.abortedLockId;
    if (warnings.length) out.warnings = warnings;
    return out;
  }

  async function status(issueArg) {
    const number = parseIssue(issueArg);
    const ticket = (await backend.readLedger()).tickets[number];
    const issue = await backend.getIssue(number);
    const labels = workflowLabels(issue);
    return { ...describe(number, ticket), labels, inSync: sameLabels(labels, labelsFor(config, ticket?.state)) };
  }

  async function assign(issueArg, runArg, { files, note } = {}) {
    const number = parseIssue(issueArg);
    const runId = parseRunId(runArg);
    const scope = parseFiles(files);
    const result = await acquire(number, { type: 'assign', runId }, async (ticket, tickets) => {
      const issue = await loadIssue(number);
      requireApproval(number, issue);
      if (ticket?.state) refuse('ALREADY_ASSIGNED', `Issue #${number} is already assigned (${ticket.state}).`);
      requireLabels(number, issue, null);

      let active = 0;
      for (const [other, entry] of Object.entries(tickets)) {
        const isActive = ACTIVE_STATES.has(entry.state);
        if (!isActive && entry.state !== 'readyForOwner') continue;
        const overlap = scope.find((file) => entry.files.some((taken) => pathsOverlap(file, taken)));
        if (!isActive && !overlap) continue;
        if ((await backend.getIssue(Number(other))).state !== 'open') continue;
        if (overlap) refuse('OVERLAP', `${overlap} overlaps issue #${other}.`);
        if (isActive) active += 1;
      }
      if (active >= config.maxConcurrentDevelopmentTickets) {
        refuse('CAP_REACHED', `${active} tickets are already active (limit ${config.maxConcurrentDevelopmentTickets}).`);
      }
      return {
        state: 'queued', cycle: 0, files: scope, scope: note ? String(note).slice(0, 8000) : null, assignedBy: runId,
        holder: null, developer: null, pr: null, sha: null, qaPassedSha: null, reviewedSha: null,
        // Lets an earlier rollback still recognize its own write.
        ...(ticket?.abortedLockId ? { abortedLockId: ticket.abortedLockId } : {}),
      };
    }, note ? () => backend.comment(number, `**Assigned for development** (correction cycle 0 of ${config.maxCorrectionCycles})\n\n${note}`) : undefined);
    // Labels are already in place, so nothing after this point may fail the assignment.
    return describe(number, result.next);
  }

  async function claim(issueArg, runArg) {
    const number = parseIssue(issueArg);
    const runId = parseRunId(runArg);
    const result = await acquire(number, { type: 'claim', runId }, async (ticket) => {
      const issue = await loadIssue(number);
      requireApproval(number, issue);
      const current = ticket?.state ? ticket : undefined;
      requireState(number, current, config.claimableStates);
      const cycleOk = Number.isInteger(current.cycle)
        && (current.state === 'queued' ? current.cycle === 0 : current.cycle >= 1 && current.cycle <= config.maxCorrectionCycles);
      if (!cycleOk) refuse('CYCLE_LIMIT', `Issue #${number} cycle ${current.cycle} is outside the limit of ${config.maxCorrectionCycles} corrections.`);
      requireLabels(number, issue, current.state);
      return { ...current, state: 'inProgress', holder: runId, developer: runId };
    });
    return describe(number, result.next);
  }

  async function submit(issueArg, runArg, { cycle, pr, sha } = {}) {
    const number = parseIssue(issueArg);
    const runId = parseRunId(runArg);
    const prNumber = parseIssue(pr);
    const commit = parseSha(sha);
    if (!/^[0-9]+$/.test(String(cycle ?? ''))) throw new WorkflowError('BAD_INPUT', 'The cycle returned by claim is required.', 1);
    const result = await transition(number, { type: 'submit', runId, sha: commit }, async (ticket) => {
      const issue = await loadIssue(number);
      requireApproval(number, issue);
      requireState(number, ticket?.state ? ticket : undefined, ['inProgress']);
      requireHolder(number, ticket, runId);
      if (Number(cycle) !== ticket.cycle) refuse('STALE_CYCLE', `Cycle ${cycle} is not the current cycle ${ticket.cycle}.`);
      requireLabels(number, issue, ticket.state);
      if (ticket.pr && ticket.pr !== prNumber) refuse('BAD_PULL_REQUEST', `Corrections must stay on pull request #${ticket.pr}.`);
      if (ticket.sha === commit) refuse('NO_NEW_COMMIT', 'A correction must submit a new commit.');
      const pull = await loadPullRequest(number, prNumber);
      if (pull.headSha !== commit) refuse('STALE_COMMIT', `Pull request #${prNumber} head is ${pull.headSha}, not ${commit}.`);
      return { ...ticket, state: 'qa', holder: null, lockId: null, pr: prNumber, sha: commit, qaPassedSha: null, reviewedSha: null };
    });
    return finish(number, result, 'Submitted for QA');
  }

  async function startStage(stage, issueArg, runArg) {
    const number = parseIssue(issueArg);
    const runId = parseRunId(runArg);
    const result = await transition(number, { type: `start-${stage}`, runId }, async (ticket) => {
      const issue = await loadIssue(number);
      requireApproval(number, issue);
      requireState(number, ticket?.state ? ticket : undefined, [stage]);
      requireLabels(number, issue, stage);
      if (ticket.holder !== null) refuse('ALREADY_STARTED', `${stage} for commit ${ticket.sha} was already started.`);
      if (runId === ticket.developer || runId === ticket.tester) refuse('NOT_INDEPENDENT', `${stage} must run independently of earlier stages.`);
      if (stage === 'review' && ticket.qaPassedSha !== ticket.sha) refuse('QA_REQUIRED', 'QA has not passed on this commit.');
      await requireHead(number, ticket, ticket.sha);
      return { ...ticket, holder: runId };
    });
    return describe(number, result.next);
  }

  async function recordResult(stage, issueArg, runArg, { sha, result: verdict, note } = {}) {
    const number = parseIssue(issueArg);
    const runId = parseRunId(runArg);
    const commit = parseSha(sha);
    if (verdict !== 'pass' && verdict !== 'fail') throw new WorkflowError('BAD_INPUT', 'Result must be pass or fail.', 1);
    if (verdict === 'fail' && !String(note ?? '').trim()) throw new WorkflowError('BAD_INPUT', 'A failed result needs a note describing the failure.', 1);

    const result = await transition(number, { type: stage, runId, sha: commit, verdict }, async (ticket) => {
      const issue = await loadIssue(number);
      requireApproval(number, issue);
      requireState(number, ticket?.state ? ticket : undefined, [stage]);
      requireHolder(number, ticket, runId);
      requireLabels(number, issue, stage);
      if (stage === 'review' && ticket.qaPassedSha !== commit) refuse('QA_REQUIRED', 'QA has not passed on this commit.');
      await requireHead(number, ticket, commit);

      const base = { ...ticket, holder: null, ...(stage === 'qa' ? { tester: runId } : {}) };
      if (verdict === 'pass') {
        return stage === 'qa'
          ? { ...base, state: 'review', qaPassedSha: commit }
          : { ...base, state: 'readyForOwner', reviewedSha: commit };
      }
      const failed = { ...base, qaPassedSha: null, reviewedSha: null, tester: null, lastFailure: { stage, sha: commit, note: String(note).slice(0, 4000) } };
      return ticket.cycle < config.maxCorrectionCycles
        ? { ...failed, state: 'changesRequested', cycle: ticket.cycle + 1 }
        : { ...failed, state: 'escalated', reason: `${stage} failed after ${config.maxCorrectionCycles} correction cycles` };
    });
    const label = stage === 'qa' ? 'QA' : 'Code review';
    const summary = result.next.state === 'escalated'
      ? `${label} failed; escalated to owner`
      : `${label} ${verdict === 'pass' ? 'passed' : `failed; returned for correction cycle ${result.next.cycle}`}`;
    return finish(number, result, summary, note, { onPullRequest: true });
  }

  async function escalate(issueArg, runArg, { note } = {}) {
    const number = parseIssue(issueArg);
    const runId = parseRunId(runArg);
    if (!String(note ?? '').trim()) throw new WorkflowError('BAD_INPUT', 'Escalation needs a note.', 1);
    const result = await transition(number, { type: 'escalate', runId }, (ticket) => {
      requireState(number, ticket?.state ? ticket : undefined, [...ACTIVE_STATES]);
      if (ticket.holder !== null) requireHolder(number, ticket, runId);
      return { ...ticket, state: 'escalated', holder: null, lockId: null, reason: String(note).slice(0, 500) };
    });
    return finish(number, result, 'Escalated to owner', note);
  }

  async function sync(issueArg) {
    const number = parseIssue(issueArg);
    const ticket = (await backend.readLedger()).tickets[number];
    if (!ticket) refuse('NOT_ASSIGNED', `Issue #${number} has no workflow state.`);
    await projectOrAttention(number);
    return status(number);
  }

  return {
    status,
    assign,
    claim,
    submit,
    startQa: (issue, runId) => startStage('qa', issue, runId),
    startReview: (issue, runId) => startStage('review', issue, runId),
    recordQa: (issue, runId, options) => recordResult('qa', issue, runId, options),
    recordReview: (issue, runId, options) => recordResult('review', issue, runId, options),
    escalate,
    sync,
  };
}
