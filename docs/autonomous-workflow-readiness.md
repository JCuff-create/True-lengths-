# Autonomous workflow readiness report

Prepared for controlled activation. Recurring paid automations are not active. Nothing in this report authorizes merge, deploy, production access, or branch-protection changes.

## Ready

- Isolated branch `chore/autonomous-workflow-config` contains the project rules, subagents, skill, hooks, claim script, and workflow docs.
- Draft configuration pull request: https://github.com/JCuff-create/True-lengths-/pull/26
- Trial ticket: https://github.com/JCuff-create/True-lengths-/issues/25 labeled `proposed`, not `approved`. Claiming that issue fails closed.
- Proposed triggers are supported: scheduled cron, GitHub issue label changed, draft pull request opened, and pull request pushed.
- Ticket claiming uses an `approved` check, an `agent:in-progress` lock, and first-claim-wins comments.
- Failed QA returns work to development through `agent:changes-requested`.
- Correction cycles stop at 2, then escalate with `agent:blocked` and `agent:needs-owner`.
- Code review requires a passing QA result on the latest pull request commit.
- `main` protection is currently on: required checks `verify` and `security`, one approving review, dismiss stale reviews, require last-push approval, enforce admins, no force-push.
- Proposed backlog is in `docs/proposed-backlog.md`. No proposed ticket is approved.

## Remaining blockers

1. Recurring automations are not created or activated. That still needs owner approval because each run is billed.
2. Scheduled automations default to UTC. The editor must be confirmed on `America/New_York`, or a `CRON_TZ=America/New_York` cron must be entered and the first run checked.
3. Cloud Agent environment config is not on `main`. Draft PR #6 adds `.cursor/environment.json` and is still open. Cloud agents can still clone the repo, but tests may need a prepared environment.
4. A live cloud-agent boot was not run, so rule and hook loading in a paid cloud VM is documented from product support and repository files, not from a live cloud transcript.
5. The trial ticket must stay unapproved until the owner adds `approved`.
6. This configuration pull request must not be merged without explicit owner approval. Until it lands on the branch automations check out, cloud runs from `main` will not see these rules and hooks.
7. `GITHUB_BRANCH_PROTECTION.md` is stale: it still says `main` is unprotected. Live GitHub protection is on. Do not "repair" protection from that document.
8. Pilot readiness still depends on owner-only items: independent verification, production index readiness, production control review, and any later merge or deploy approval.
9. Cloud Agent spend limits should be confirmed in the dashboard before any automation is turned on.
10. The repository had no open issues before the trial ticket. Lead runs will no-op until an issue is approved.

## Manual configuration still required

- Review and, if desired, approve the draft configuration pull request.
- Add `approved` to the trial ticket only when ready for a dry run.
- Confirm dashboard spend limits.
- Create the five automations from `docs/autonomous-workflow.md` and leave them off.
- After a successful dry run, activate automations one at a time.
