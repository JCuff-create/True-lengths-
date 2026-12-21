# Fifth independent audit remediation — PR #23

This report covers the confirmed fifth-audit findings requested for this pass. It does not declare the application secure, ready for a single-salon pilot, or ready for commercial deployment.

| Item | Value |
|---|---|
| Branch | `security/commercial-audit-20261219` |
| Pull request | https://github.com/JCuff-create/True-lengths-/pull/23 |
| Baseline commit | `ce0fb9e65f8bb162bb2af858dedf0c150b09ba2c` |
| Remediation commit | `5df992feb74748c41240be9966b7f197c739765c` |
| Source of truth | `FIFTH_INDEPENDENT_SECURITY_AUDIT.md` |
| Production writes | None |
| Merge / deploy | Not performed |
| Index deploy | Not performed |
| Branch protection | Unchanged |
| Gift-card purchasing | Remains disabled unless a non-production emulator flag is set |

## Fail-before evidence

The fifth-audit negative tests were written and run against `ce0fb9e` before the application fixes.

| Suite | Result on `ce0fb9e` |
|---|---|
| `tests/fifthAuditRemediation.unit.test.ts` | 1 passed, 9 failed |
| `tests/fifthAuditRemediation.rules.mjs` | 2 passed, 0 failed |
| `tests/fifthAuditRemediation.persistence.mjs` with genuine Auth emulator ID tokens | 6 passed, 3 failed |

Failed unit cases: missing local calendar-date helpers; customer, stylist, and owner interfaces still parsed appointment dates as UTC or built booking dates with `toISOString()`; stylist “Today’s” schedule was not date-filtered; appointment overlap and staff-invitation uniqueness indexes were undeclared.

Failed API cases: a second pending invitation for the same salon email returned `200`; concurrent create left 2 pending invitations; concurrent reissue left 2 pending invitations with statuses `200,200`.

Passing fail-before cases: marketing inactive-client fixture dates; client invitation immutability; default-deny of invitation lock documents; sequential create/revoke/reissue; authorization and cross-salon denial; revoked-invite consume denial; appointment create/cancel/reschedule already stored `YYYY-MM-DD`; gift-card purchasing remained disabled.

## Fixes and after-fix evidence

### FA-04 — Staff invitation concurrency

- Create, revoke, and reissue now run in Firestore transactions.
- A salon-and-email lock document serializes concurrent invitation writes. Clients cannot read or write `staffInviteLocks`.
- At most one live pending invitation is allowed per normalized email and salon. A second create returns `409`.
- Concurrent reissue leaves one pending invitation. The losing request returns `409`.
- Concurrent revoke and reissue cannot leave two live credentials.
- Authorization, 14-day expiry, cross-salon `404`, consume rules, and `staffInviteAudit` rows are preserved. Audit writes now commit in the same transaction as the invitation change.
- After fix: sequential create, revoke, and reissue still succeed; 8/8 concurrent reissue trials left one pending invitation.

### Appointment date integrity

- `src/lib/calendarDate.ts` parses and formats `YYYY-MM-DD` as local calendar dates at noon, without UTC conversion.
- Customer booking builds upcoming dates from the local calendar day. Customer appointment cards and the home banner display the stored local day.
- Stylist “Today’s Client Schedule” filters to the local calendar day, and still shows in-progress work. Hair-formula dates use the local day.
- Owner calendar today and tomorrow strings use the same local helpers.
- Marketing inactive-client comparisons parse date-only visit values as local calendar dates.
- Unit tests cover America/New_York, America/Los_Angeles, Pacific/Auckland, UTC, Pacific/Honolulu, US spring-forward `2026-03-08`, and US fall-back `2026-11-01`.
- API tests book `2026-12-21`, reschedule to `2026-12-22`, cancel, and confirm the stored date stays a date-only string.

### Firestore indexes

Declared, not deployed:

- `appointments`: `salonId` + `stylistId` + `date`
- `staffInvites`: `email` + `salonId`
- `staffInvites`: `salonId` + `email` + `status`

Other production queries were inspected. Remaining salon-scoped lists use a single `salonId` equality, which does not need a composite index. Existing composites already cover `users` salon/role/status, `appointments` salon/status and customer/salon, and `giftCards` creator/salon. Deployment instructions are in `DEPLOYMENT.md`. Indexes were not deployed.

## After-fix local results

| Suite | Result |
|---|---|
| Fifth-audit unit tests | 10 passed, 0 failed |
| `npm run test:security` | 62 passed, 0 failed |
| Firestore rules | 167 passed; first-audit rules 8 passed; second-audit rules 13 passed; fourth-audit rules 7 passed; fifth-audit rules 2 passed |
| Storage rules | 4 passed |
| Auth emulator with genuine ID tokens | 4 passed |
| Second-audit Auth API | 16 passed, 0 failed |
| Third-audit Auth API | 10 passed, 0 failed |
| Fourth-audit Auth API | 6 passed, 0 failed |
| Fifth-audit Auth API | 9 passed, 0 failed |
| Concurrent reissue race, 8 trials | 8/8 left 1 pending invitation |
| AI rules | 15 passed |
| Lint, AI, inventory, marketing, loyalty, availability, password reset, stylist directory, secret scan, production audit, build | Passed |
| Hosted `verify` and `security` on `5df992f` | Both SUCCESS; fifth-audit Auth API 9 passed, 0 failed |

Previous IA, SA, TA, and FA remediations continued to pass in the existing suites. Gift-card purchasing remained disabled.

## Remaining risks

- IA-14: `main` still requires zero approving reviews. Branch protection was not changed.
- Gift-card purchasing remains disabled until a real payment processor exists.
- The declared appointment and invitation indexes still need a separately approved deploy and `READY` verification before production booking or invitation uniqueness can be relied on.
- Unused legacy production enrollment links still need an authorized read-only inventory.
- Records missing `salonId` still fail closed pending a reviewed migration.
- Production IAM, backups, restore, `APP_URL`, residual avatar tokens, and Cloud Run proxy headers remain unverified in this pass.
- FN-03, FN-04, FN-05, and FN-06 from the fifth audit were not in this remediation scope.
- Independent verification of the updated release commit is still required.
- Passing local tests is not a release or security certification.

See `PRODUCTION_READINESS_CHECKLIST.md` for the read-only production review items. No production records were read or modified. Indexes were not deployed.
