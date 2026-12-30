---
name: salon-os-workflow
description: Runs the True Lengths Salon OS autonomous workflow with lead, development, QA, code review, and daily reporting agents. Use when dispatching approved GitHub issues, verifying draft pull requests, or preparing the daily report.
disable-model-invocation: true
---

# Salon OS workflow

Read `.cursor/workflow/limits.json` and `docs/autonomous-workflow.md` before dispatching work. All state changes go through `node scripts/agent-workflow.mjs`.

## Dispatch

1. Lead Engineering Agent assigns at most two scoped tickets from approved issues.
2. Development Agent claims one ticket, implements it in an isolated worktree, runs tests, and submits a draft pull request.
3. QA Agent independently verifies the submitted commit.
4. A failed result returns the ticket to development, at most twice.
5. For review, run `start-review`, give the returned `pr` and `sha` to the Code Review Agent, then record its verdict with `review`.
6. Daily Reporting Agent summarizes status. It does not assign or implement work.

Use a separate subagent and a fresh run ID for each stage.

## Guardrails

- `proposed` is not `approved`.
- Stop work on a ticket when a workflow command exits nonzero. On `STALE_COMMIT`, escalate. On `SYNC_REQUIRED`, run `sync` once.
- Do not start extra agents to retry a failed run.
- Preserve the production safety rule. Merge and deploy still need the owner's explicit approval.
