# Autonomous workflow readiness report

Prepared for controlled activation. Recurring paid automations are not active. Nothing in this report authorizes merge, deploy, production access, or branch-protection changes.

## Ready

- Isolated branch `chore/autonomous-workflow-config` contains the project rules, subagents, skill, hooks, workflow scripts, and docs.
- Draft configuration pull request: https://github.com/JCuff-create/True-lengths-/pull/26
- Trial ticket: https://github.com/JCuff-create/True-lengths-/issues/25 labeled `proposed`, not `approved`. Claiming that issue fails closed.
- Proposed triggers are supported: scheduled cron and GitHub issue label changed.
- Claims and assignments use an atomic git-ref ledger, are scoped to one cycle, accept only `queued` and `changesRequested`, and compare run IDs exactly.
- Failed QA or review returns work to development for at most two correction cycles, then escalates to the owner.
- Code review requires a passing QA result on the latest pull request commit.
- `npm run test:agent-workflow` covers these rules and runs in the `verify` job.
- `main` protection is on and unchanged. `GITHUB_BRANCH_PROTECTION.md` now matches the live settings.
- Proposed backlog is in `docs/proposed-backlog.md`. No proposed ticket is approved.

## Remaining blockers

1. Automations are not created or activated. Each run is billed and needs owner approval.
2. Scheduled automations default to UTC. Confirm `America/New_York` in the editor, or use a `CRON_TZ=America/New_York` cron, and check the first run.
3. This configuration is not on `main`. Event-driven automations that start from `main` will not see it until pull request #26 is merged with owner approval.
4. `main` requires one approving review, and `JCuff-create` is the only collaborator. Pull requests authored by that account, including #26 and those opened by automations running as the owner, need another reviewer with write access.
5. No live cloud agent has run. Rule and hook loading in the cloud is confirmed only from product documentation.
6. Cloud agents use a narrower GitHub token than the GitHub App. It is unverified whether that token can create `refs/agent-workflow/` refs and edit issue labels, comments, and assignees. If it cannot, the scripts fail closed and the owner would need to supply a fine-grained `GH_TOKEN` scoped to this repository.
7. It is unverified whether a label added by one automation starts another automation.
8. Cloud Agent environment config is not on `main`. Draft PR #6 is stale. Emulator tests need Java 25 in the cloud environment.
9. Cloud Agent spend limits must be confirmed in the dashboard.
10. The trial ticket stays unapproved until the owner replaces `proposed` with `approved`.
11. `tests/stagingReadiness.emulator.mjs` is not wired into any script and fails during setup. See TL-09.
12. Pilot readiness still depends on owner-only items: independent verification, production index readiness, production control review, and any later merge or deploy approval.

## Known limitations

- If an agent dies while holding a ticket, the ticket stays held until the owner closes the issue.
- A commit pushed after review does not clear `agent:ready-for-owner`. Compare `reviewedSha` with the head commit before merging.
- Hooks match command text and are a backstop. Branch protection and withheld production credentials are the hard controls.

## Manual configuration still required

- Arrange an approving reviewer for pull request #26.
- Confirm dashboard spend limits and keep production credentials out of the Cloud Agent environment.
- Provide a Cloud Agent environment with Node 22 and Java 25.
- On Teams or Enterprise plans, disable "Automatically fix CI Failures" so fixes stay inside the correction limit.
- Create the five automations from `docs/autonomous-workflow.md`. Saving activates an automation, so turn each one off immediately if it is not meant to run.
- Replace `proposed` with `approved` on the trial ticket when ready for a dry run.
- After a successful dry run, activate automations one at a time.
