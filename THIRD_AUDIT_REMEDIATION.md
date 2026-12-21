# Third independent audit remediation — PR #23

This report covers the four confirmed findings from `THIRD_INDEPENDENT_SECURITY_AUDIT.md`. It does not declare the application secure, ready for a single-salon pilot, or ready for commercial deployment.

| Item | Value |
|---|---|
| Branch | `security/commercial-audit-20261219` |
| Pull request | https://github.com/JCuff-create/True-lengths-/pull/23 |
| Baseline commit | `cfbef20b4717bc7defdab2fdfe177e3736dc6393` |
| Remediation commit | `087d5dd940e17abd5ed2f9f69d80154b09e9e9f1` |
| Source of truth | Third independent audit report |
| Production writes | None |
| Merge / deploy | Not performed |
| Branch protection | Unchanged |
| Gift-card purchasing | Remains disabled unless a non-production emulator flag is set |

## Fail-before evidence

The third-audit negative tests were written and run against `cfbef20` before the application fixes.

| Suite | Result on `cfbef20` |
|---|---|
| `tests/thirdAuditRemediation.unit.test.ts` | 1 passed, 5 failed |
| `tests/thirdAuditRemediation.persistence.mjs` with genuine Auth emulator ID tokens | 3 passed, 7 failed |

Failed cases: legacy booking link without `expiresAt`; missing public salon registration; unknown public salon accepted as a generic 400; concurrent first-time enrollment creating two memberships; gift-card redemption without an idempotency key; concurrent same-key debit; conflicting reuse of a key; missing gift-card client.

Passing fail-before cases: existing membership preserved under concurrent enrollment; delayed retry that already supplied the original key; production gift-card purchasing disabled.

## Fixes and after-fix evidence

### TA-01 — Concurrent enrollment

- `users/{uid}` is read inside the enrollment transaction.
- New profiles are created with `transaction.create`. An existing membership is returned unchanged and a second credential is not consumed.
- Profile creation and privileged credential consumption commit in the same transaction.
- After fix: `TA-01 concurrent enrollment cannot overwrite salon membership` and `TA-01 existing membership survives concurrent public and privileged enrollment` passed with genuine Auth tokens.

### TA-02 — Public customer registration

- Permanent public URL: `/?salon=<salonId>`, separate from privileged `/?salonLink=` credentials.
- `GET /api/public/salons/:salonId` validates that the salon exists and returns only public name data.
- Public registration requires a verified email, server-assigned `customer` membership, enrollment rate limiting, and rejects client-supplied `salonId`, `role`, or `status`.
- After fix: two independent verified customers enrolled through the same public salon URL as `customer` only. Unknown salons and unverified accounts were rejected.

### TA-03 — Gift-card idempotency

- Every redemption requires an idempotency key.
- The staff client generates a key and preserves it across retries until the server confirms the redemption.
- Results are stored transactionally. Conflicting reuse of the same key returns `409`.
- After fix: missing keys were rejected; concurrent and 31-second delayed retries with the original key debited once; conflicting reuse was rejected. Production checkout remained `503`.

### TA-04 — Legacy credentials

- Missing, invalid, or expired `expiresAt` values fail closed for booking links and invitations.
- `scripts/inventory-legacy-enrollment-links.mjs` is read-only and refuses production scans unless a later authorized `--read-only-production` run is approved.
- Emulator inventory of `BK-LEGACYE2E` reported one unused legacy link and wrote `0` records.
- Reviewed plan: `docs/legacy-enrollment-links-remediation.md`. Production records were not read or modified.

## After-fix local results

| Suite | Result |
|---|---|
| Third-audit unit tests | 6 passed, 0 failed |
| `npm run test:security` | 48 passed, 0 failed |
| Independent remediation unit tests | 30 passed, 0 failed |
| Firestore rules | 167 passed; first-audit rules 8 passed; second-audit rules 13 passed |
| Storage rules | 4 passed |
| Auth emulator with genuine ID tokens | 4 passed |
| Second-audit Auth API | 16 passed, 0 failed |
| Third-audit Auth API | 10 passed, 0 failed |
| AI rules | 15 passed |
| Lint, secret scan, production audit, build | Passed |
| Hosted `verify` and `security` on `087d5dd` | Both SUCCESS; third-audit Auth API 10 passed, 0 failed |

Browser checks on the loopback emulator app confirmed the public salon signup page, owner public URL display, and staff gift-card redemption. Production gift-card purchasing remained disabled.

## Remaining risks

- IA-14: `main` still requires zero approving reviews. Branch protection was not changed.
- Gift-card purchasing remains disabled until a real payment processor exists.
- Unused legacy production enrollment links still need an authorized read-only inventory and owner review before deploy.
- Records missing `salonId` still fail closed pending a reviewed migration.
- Production backups, restore, IAM, `APP_URL`, residual avatar tokens, and Cloud Run proxy headers remain unverified in this pass.
- Independent verification of the updated release commit is still required.
- Passing local tests is not a release or security certification.
