# GitHub branch protection

Repository: `https://github.com/JCuff-create/True-lengths-`  
Default branch: `main`  
Inspected: 2026-12-19

These settings were **not** changed. `main` is currently unprotected.

```text
GET /repos/JCuff-create/True-lengths-/branches/main
protected: false

GET /repos/JCuff-create/True-lengths-/branches/main/protection
404 Branch not protected
```

## Workflows currently on `main`

| Workflow file | Trigger | Job name | Required today? |
|---|---|---|---|
| `.github/workflows/ci.yml` | `pull_request`, push to `main` and `cursor/**` | `verify` | No. Latest `main` check-run named `verify` succeeded, but protection is off. |
| `.github/workflows/skillspector.yml` | `pull_request` only when skill files change, plus `workflow_dispatch` | `scan` | No. Path filters mean this check does not run on every pull request. |

`Security` is **not** on `main` yet. It is added by this branch in `.github/workflows/security.yml`.

## Checks to require after this branch is pushed and the workflows have run once

Require these status checks before merging into `main`:

1. `verify` — GitHub Actions job from workflow `CI`
2. `security` — GitHub Actions job from workflow `Security`

Do **not** require `scan` as a global merge gate. SkillSpector runs only when skill paths change, so requiring it would block unrelated pull requests.

Also enable:

- Require a pull request before merging
- Require branches to be up to date before merging
- Do not allow bypassing the above settings
- Restrict who can push to `main`

## When to apply protection

Apply protection only after a pull request from this branch shows both `verify` and `security` succeeding, and only with explicit authorization. Do not require `scan` globally.

## Proposed protection payload

Apply only with explicit authorization:

```bash
gh api --method PUT repos/JCuff-create/True-lengths-/branches/main/protection --input - <<'EOF'
{
  "required_status_checks": {
    "strict": true,
    "contexts": ["verify", "security"]
  },
  "enforce_admins": true,
  "required_pull_request_reviews": {
    "required_approving_review_count": 1
  },
  "restrictions": null
}
EOF
```

If the repository uses GitHub rulesets instead of classic protection, require the same two check names: `verify` and `security`.
