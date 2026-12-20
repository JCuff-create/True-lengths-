# Final pilot release acceptance checklist

This checklist is for a later controlled single-salon pilot decision. Completing the code remediations on PR #23 does not by itself authorize merge, deploy, or production writes.

| Gate | Status | Evidence or remaining action |
|---|---|---|
| Work performed on `security/commercial-audit-20261219` / PR #23 | Done | Security worktree only |
| Second-audit P0/P1 code findings remediated | Done locally | See `SECOND_AUDIT_REMEDIATION.md` |
| Independent negative tests in mandatory CI | Done locally | `verify` and `security` now run the second-audit suites |
| Genuine Auth emulator tokens in Auth tests | Done locally | `test:auth` and `test:pilot-api` |
| Previously verified IA-01..IA-06 controls preserved | Done locally | Existing remediation suites still passed |
| Gift-card purchasing remains disabled in production | Done | Production checkout stays fail closed |
| Complete local suite | Done | Lint, unit, security, rules, storage, Auth, AI rules, secrets, audit, build |
| Hosted `verify` and `security` on the updated commit | Pending | Wait for GitHub checks after push |
| Independent verification of the updated release commit | Pending | Request a fresh independent reassessment |
| `main` requires an approving review (IA-14) | Remaining | Do not change protection without approval |
| Reviewed `salonId` migration | Remaining | Dry-run only; no live migration |
| Staging verification of backups, PITR, restore, IAM, `APP_URL` | Unverified this pass | Requires separate authorization |
| Residual production avatar download tokens | Unverified this pass | Do not revoke without approval |
| Cloud Run forwarded-header / `trust proxy` behavior | Unverified | Production proxy was not observed |
| Merge PR #23 | Not authorized | Requires explicit approval after independent verification |
| Production deploy | Not authorized | Requires explicit approval |
| Production data writes | Not authorized | No live records were modified |

## Acceptance rule

A single-salon pilot can be reconsidered only after independent verification of the updated commit, hosted mandatory checks succeed, gift-card purchasing stays disabled, unused legacy invitations remain expired or revoked, and the unverified production controls above are reviewed. This application should not be described as completely secure.
