# Final pilot release acceptance checklist

This checklist is for a later controlled single-salon pilot decision. Completing the code remediations on PR #23 does not by itself authorize merge, deploy, index deploy, or production writes.

| Gate | Status | Evidence or remaining action |
|---|---|---|
| Work performed on `security/commercial-audit-20261219` / PR #23 | Done | Security worktree only |
| Second-audit P0/P1 code findings remediated | Done locally | See `SECOND_AUDIT_REMEDIATION.md` |
| Third-audit TA-01..TA-04 code findings remediated | Done locally | See `THIRD_AUDIT_REMEDIATION.md` |
| Fourth-audit FA-01..FA-03 code findings remediated | Done locally | See `FOURTH_AUDIT_REMEDIATION.md` |
| Fifth-audit FA-04 invitation concurrency remediated | Done locally | See `FIFTH_AUDIT_REMEDIATION.md` |
| Appointment date-only display and booking dates use the local calendar day | Done locally | Time zone, DST, create, display, cancel, and reschedule tests |
| Independent negative tests in mandatory CI | Done locally | `verify` and `security` run the second-audit through fifth-audit suites |
| Genuine Auth emulator tokens in Auth tests | Done locally | `test:auth`, `test:pilot-api`, `test:third-audit-api`, `test:fourth-audit-api`, and `test:fifth-audit-api` |
| Previously verified IA/SA/TA/FA controls preserved | Done locally | Existing remediation suites still passed |
| Concurrent enrollment cannot overwrite salon membership | Done locally | Third-audit Auth API races |
| Concurrent staff-invitation reissue leaves one pending invitation | Done locally | Fifth-audit Auth API, 8/8 races |
| Public salon registration is separate from privileged credentials | Done locally | `/?salon=<salonId>` enrolled two customers as `customer` only |
| Gift-card redemption requires a durable idempotency key | Done locally | Missing, concurrent, conflicting, and delayed retries |
| Gift-card redemption uses integer cents | Done locally | Sub-cent, zero, negative, malformed, and out-of-range amounts rejected |
| Disabled and pending accounts cannot write personal profile fields | Done locally | Firestore rules and previously issued token reuse after disable |
| Staff invitation email, role, salon, and expiry are immutable from the client | Done locally | Server create, revoke, reissue, uniqueness lock, and audit trail |
| Legacy enrollment credentials without valid expiry fail closed | Done locally | Missing, invalid, and expired booking links rejected |
| Read-only legacy-link inventory and remediation plan | Done | Emulator inventory wrote 0 records; production was not scanned |
| Gift-card purchasing remains disabled in production | Done | Production checkout stays fail closed |
| Complete local suite | Done | Lint, unit, security, rules, storage, Auth, AI rules, secrets, audit, build |
| Hosted `verify` and `security` on the updated commit | Done | Both checks SUCCESS on `5df992f`; fifth-audit Auth API 9 passed, 0 failed |
| Independent verification of the updated release commit | Pending | Request a fresh independent reassessment |
| `main` requires an approving review (IA-14) | Done | One approving review required as of 2026-12-30; see `GITHUB_BRANCH_PROTECTION.md` |
| Reviewed `salonId` migration | Remaining | Dry-run only; no live migration |
| Authorized production inventory of legacy enrollment links | Remaining | Do not scan or modify production records without approval |
| Production appointment overlap index `salonId` + `stylistId` + `date` | Declared locally | Deploy and `READY` verification still require separate approval |
| Staff-invitation uniqueness indexes | Declared locally | Deploy and `READY` verification still require separate approval |
| Staging verification of backups, PITR, restore, IAM, `APP_URL` | Unverified this pass | See `PRODUCTION_READINESS_CHECKLIST.md` |
| Residual production avatar download tokens | Unverified this pass | Do not revoke without approval |
| Cloud Run forwarded-header / `trust proxy` behavior | Unverified | Production proxy was not observed |
| Post-verification customer session entry (FN-03) | Remaining | Fifth audit recorded a reload workaround |
| Merge PR #23 | Not authorized | Requires explicit approval after independent verification |
| Production deploy | Not authorized | Requires explicit approval |
| Production index deploy | Not authorized | Requires explicit approval |
| Production data writes | Not authorized | No live records were modified |

## Acceptance rule

A single-salon pilot can be reconsidered only after independent verification of the updated commit, hosted mandatory checks succeed, gift-card purchasing stays disabled, unused legacy enrollment links remain expired, revoked, or fail closed, the appointment overlap index is deployed and `READY`, and the unverified production controls above are reviewed. This application should not be described as completely secure.
