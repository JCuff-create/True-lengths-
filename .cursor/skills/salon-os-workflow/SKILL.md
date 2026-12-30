---
name: salon-os-workflow
description: Runs the True Lengths Salon OS autonomous workflow with lead, development, QA, code review, and daily reporting agents. Use when dispatching approved GitHub issues, verifying draft pull requests, or preparing the daily report.
---

# Salon OS workflow

Read `.cursor/workflow/limits.json` and `docs/autonomous-workflow.md` before dispatching work.

## Dispatch

1. Lead Engineering Agent reviews approved issues and assigns at most two scoped tickets.
2. Development Agent claims one queued or returned ticket, implements it in an isolated worktree, runs tests, and opens a draft pull request.
3. QA Agent independently verifies that draft pull request on the latest commit.
4. Failed QA returns the ticket to development automatically through `agent:changes-requested`.
5. Code Review Agent starts only after QA passes on the latest commit.
6. Daily Reporting Agent summarizes status. It does not assign or implement work.

Launch independent QA and review in separate subagents. Do not let the development agent verify its own work.

## Guardrails

- `proposed` is not `approved`.
- Skip any issue whose claim script fails.
- Stop when the concurrent ticket cap, correction-cycle cap, or per-revision QA/review cap is reached.
- After two failed cycles, escalate to the owner with `agent:needs-owner`.
- Do not start extra agents to retry a failed run.
- Preserve the production safety rule. Merge and deploy still need the owner's explicit approval.
