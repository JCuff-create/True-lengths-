# Autonomous development workflow

This configuration coordinates True Lengths Salon OS work through five agent roles. It uses the four project rules in `.cursor/rules/` and does not authorize merge, deploy, or production changes.

`proposed` is not approval. Agents must stop when no issue is labeled `approved`.

## Roles

| Role | Subagent | Job |
| --- | --- | --- |
| Lead Engineering Agent | `/lead-engineering` | Review approved issues, find dependencies, assign at most two scoped tickets |
| Development Agent | `/development` | Claim one ticket, implement it in an isolated worktree, run tests, open a draft pull request |
| QA Agent | `/qa` | Independently verify the latest draft pull request commit and return failures |
| Code Review Agent | `/code-review` | Review only after QA passed on the latest commit |
| Daily Reporting | `/daily-reporting` | Summarize completed tasks, tests, outstanding issues, and pull requests |

Project subagents live in `.cursor/agents/`. Invoke one with `/lead-engineering`, `/development`, `/qa`, `/code-review`, or `/daily-reporting`.

## Schedule

Timezone: `America/New_York`. Recurring automations stay off until the owner activates them.

| Agent | When |
| --- | --- |
| Lead Engineering Agent | 7:00 AM and 9:00 PM daily |
| Daily Reporting | 6:30 AM and 5:00 PM daily |
| Development Agent | Event-driven: issue labeled `agent:queued` or `agent:changes-requested` |
| QA Agent | Event-driven: draft pull request opened, or pull request pushed |
| Code Review Agent | Event-driven: issue labeled `agent:review` |

Cursor scheduled automations default to UTC. When creating a schedule, confirm the editor is using `America/New_York`, or use a timezone-prefixed cron such as `CRON_TZ=America/New_York 0 7 * * *`. Recheck the first live run after any daylight-saving change.

## Supported triggers

These proposed triggers are supported by Cursor Automations on GitHub:

- Scheduled / cron, including two daily times as two triggers on one automation
- GitHub issue label changed
- Draft pull request opened
- Pull request pushed

Development, QA, and review stay event-driven. They do not use a recurring schedule.

## Caps and claiming

These values are in `.cursor/workflow/limits.json`:

- 2 development tickets in progress
- 2 lead assignments per run
- 2 correction cycles per ticket
- 1 QA run and 1 code-review run per pull request revision
- 4 subagents per parent session

Claiming uses `node scripts/claim-agent-ticket.mjs <issue> <run-id>`:

1. The issue must be open and labeled `approved`.
2. The script adds `agent:in-progress` and writes `agent-claim: <run-id>`.
3. The earliest claim comment wins. A later run exits without editing code.
4. An issue already labeled `agent:in-progress` is skipped unless it was returned with `agent:changes-requested`.

## QA, review, and escalation

1. Development opens or updates a draft pull request and labels the issue `agent:qa`.
2. QA tests that pull request head SHA and comments `qa-sha: <sha>`.
3. If QA fails, it labels `agent:changes-requested`. That event returns the ticket to development.
4. After two failed cycles, QA or review labels `agent:blocked` and `agent:needs-owner` and stops. The owner decides the next step.
5. Code review starts only when the issue has `agent:review` and a passing QA comment for the current head SHA.
6. If the pull request head moves, review stops and waits for QA on the new commit.

## One-time repository setup

1. Create the labels:

```bash
node scripts/setup-agent-workflow-labels.mjs
```

2. Confirm Cloud Agent spend limits before activating any automation.
3. Keep the current `main` protection unchanged: required checks `verify` and `security`, one approving review, no force-push.

## Activate and deactivate repository controls

### Project rules

- Activate: keep the `.mdc` files in `.cursor/rules/` with `alwaysApply: true`.
- Deactivate: turn a rule off in Customize → Rules.

### Subagents

- Activate: keep the files in `.cursor/agents/`.
- Deactivate: turn the subagent off in Customize, or remove its file.

### Workflow skill

- Activate: keep `.cursor/skills/salon-os-workflow/SKILL.md`.
- Deactivate: turn the skill off in Customize → Skills, or add `disable-model-invocation: true`.

### Hooks

- Activate: keep `.cursor/hooks.json` and `.cursor/hooks/`. Cloud agents load command hooks from the checked-out repository.
- Deactivate: turn the hooks off in Customize → Hooks, or remove the matching entries from `.cursor/hooks.json`.

## Activate and deactivate each automation

Do not activate these until the owner approves paid recurring runs. Create each automation in Cursor Automations, then use **Save and activate** only after that approval.

| Automation | Trigger | What it does |
| --- | --- | --- |
| Lead Engineering Agent | Daily at 7:00 AM and 9:00 PM America/New_York | Review `approved` issues and assign queued tickets |
| Development Agent | Issue label `agent:queued` or `agent:changes-requested` | Claim one ticket, implement, test, open or update a draft pull request |
| QA Agent | Draft pull request opened, and pull request pushed | Independently test the latest commit |
| Code Review Agent | Issue label `agent:review` | Review only after QA passed on the latest commit |
| Daily Reporting | Daily at 6:30 AM and 5:00 PM America/New_York | Write the daily status summary |

Leave pull request approvals disabled. Enable pull request comments for QA and review. Disable memories unless later approved.

- Activate one automation: Automations → open it → turn it on.
- Deactivate one automation: Automations → open it → turn it off.
- Stop the whole loop: turn off all five automations.

Deleting an automation is permanent. Prefer turning it off.

## Owner approval gates

Agents may open draft pull requests. They may not merge, push to `main`, deploy, change branch protection, or read production customer data or secrets.

QA success, review success, and a passing CI run are not merge approval.

## Manual dry run

1. Owner adds `approved` to the trial issue.
2. Run `/lead-engineering`, then `/development`.
3. After the draft pull request exists, run `/qa`, then `/code-review`.
4. Run `/daily-reporting`.
5. Leave recurring automations off until that dry run looks right.
