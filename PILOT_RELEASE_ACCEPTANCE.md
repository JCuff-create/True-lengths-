# Final pilot release acceptance checklist

This checklist is for a later controlled single-salon pilot decision. Completing the code remediations on PR #23 does not by itself authorize merge, deploy, or production writes.

| Gate | Status | Evidence or remaining action |
|---|---|---|
| Work performed on `security/commercial-audit-20261219` / PR #23 | Done | Security worktree only |
| Second-audit P0/P1 code findings remediated | Done locally | See `SECOND_AUDIT_REMEDIATION.md` |
| Third-audit TA-01..TA-04 code findings remediated | Done locally | See `THIRD_AUDIT_REMEDIATION.md` |
| Independent negative tests in mandatory CI | Done locally | `verify` and `security` run the second-audit and third-audit suites |
| Genuine Auth emulator tokens in Auth tests | Done locally | `test:auth`, `test:pilot-api`, and `test:third-audit-api` |
| Previously verified IA/SA controls preserved | Done locally | Existing remediation suites still passed |
| Concurrent enrollment cannot overwrite salon membership | Done locally | Third-audit Auth API races |
| Public salon registration is separate from privileged credentials | Done locally | `/?salon=<salonId>` enrolled two customers as `customer` only |
| Gift-card redemption requires a durable idempotency key | Done locally | Missing, concurrent, conflicting, and delayed retries |
| Legacy enrollment credentials without valid expiry fail closed | Done locally | Missing, invalid, and expired booking links rejected |
| Read-only legacy-link inventory and remediation plan | Done | Emulator inventory wrote 0 records; production was not scanned |
| Gift-card purchasing remains disabled in production | Done | Production checkout stays fail closed |
| Complete local suite | Done | Lint, unit, security, rules, storage, Auth, AI rules, secrets, audit, build |
| Hosted `verify` and `security` on the updated commit | Pending | Recheck after the remediation commit is pushed |
| Independent verification of the updated release commit | Pending | Request a fresh independent reassessment |
| `main` requires an approving review (IA-14) | Remaining | Do not change protection without approval |
| Reviewed `salonId` migration | Remaining | Dry-run only; no live migration |
| Authorized production inventory of legacy enrollment links | Remaining | Do not scan or modify production records without approval |
| Staging verification of backups, PITR, restore, IAM, `APP_URL` | Unverified this pass | Requires separate authorization |
| Residual production avatar download tokens | Unverified this pass | Do not revoke without approval |
| Cloud Run forwarded-header / `trust proxy` behavior | Unverified | Production proxy was not observed |
| Merge PR #23 | Not authorized | Requires explicit approval after independent verification |
| Production deploy | Not authorized | Requires explicit approval |
| Production data writes | Not authorized | No live records were modified |

## Acceptance rule

A single-salon pilot can be reconsidered only after independent verification of the updated commit, hosted mandatory checks succeed, gift-card purchasing stays disabled, unused legacy enrollment links remain expired, revoked, or fail closed, and the unverified production controls above are reviewed. This application should not be described as completely secure.
