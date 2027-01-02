# GitHub branch protection

Repository: `https://github.com/JCuff-create/True-lengths-`  
Default branch: `main`  
Inspected: 2026-12-30

`main` is protected by classic branch protection. These settings were inspected read-only and were not changed.

```text
GET /repos/JCuff-create/True-lengths-/branches/main
protected: true
protection.required_status_checks.enforcement_level: everyone

GET /repos/JCuff-create/True-lengths-/rulesets
[]
```

## Current settings

| Setting | Value |
|---|---|
| Required status checks | `verify` and `security`, both from GitHub Actions (app ID 15368) |
| Require branches to be up to date before merging | On |
| Required approving reviews | 1 |
| Dismiss stale approvals when new commits are pushed | On |
| Require approval of the most recent reviewable push | On |
| Require review from code owners | Off |
| Include administrators (`enforce_admins`) | On |
| Push restrictions | None configured |
| Allow force pushes | Off |
| Allow deletions | Off |
| Require signed commits | Off |
| Require linear history | Off |
| Require conversation resolution | Off |
| Lock branch | Off |

## Workflows on `main`

| Workflow file | Trigger | Job name | Required? |
|---|---|---|---|
| `.github/workflows/ci.yml` | `pull_request`; push to `main`, `cursor/**`, `security/**`, `feature/**` | `verify` | Yes |
| `.github/workflows/security.yml` | `pull_request`; push to `main`, `cursor/**`, `security/**`, `feature/**` | `security` | Yes |
| `.github/workflows/skillspector.yml` | `pull_request` only when skill files change; `workflow_dispatch` | `scan` | No |

Keep `scan` optional. SkillSpector runs only when skill paths change, so requiring it would block unrelated pull requests. Renaming the `verify` or `security` job would also block every merge.

## Review requirement

`JCuff-create` was the only collaborator at inspection time. GitHub does not let authors approve their own pull requests, and administrators are included in enforcement. A pull request authored by that account therefore needs approval from another account with write access.

## History

| Date | Observed state |
|---|---|
| 2026-12-19 | `main` was unprotected. |
| 2026-12-20 | `verify` and `security` were required, with zero approving reviews (finding IA-14). |
| 2026-12-30 | One approving review, stale-approval dismissal, and last-push approval are required. |

Dated audit and remediation reports describe the settings at the time they were written. Use this file, or a fresh read, for the current state.

## Re-checking

```bash
gh api repos/JCuff-create/True-lengths-/branches/main/protection
gh api repos/JCuff-create/True-lengths-/rulesets
```

Reading protection details requires admin access. Any change to these settings needs the owner's explicit approval.
