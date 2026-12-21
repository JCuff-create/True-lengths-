# Fourth independent audit remediation — PR #23

This report covers the three confirmed findings from `FOURTH_INDEPENDENT_SECURITY_AUDIT.md`. It does not declare the application secure, ready for a single-salon pilot, or ready for commercial deployment.

| Item | Value |
|---|---|
| Branch | `security/commercial-audit-20261219` |
| Pull request | https://github.com/JCuff-create/True-lengths-/pull/23 |
| Baseline commit | `2e351cd881aa2495a07f799bc69800d106c4f094` |
| Remediation commit | `bfaac0957400e84ed4574bf7c9bd927825b49dc5` |
| Source of truth | Fourth independent audit report |
| Production writes | None |
| Merge / deploy | Not performed |
| Branch protection | Unchanged |
| Gift-card purchasing | Remains disabled unless a non-production emulator flag is set |

## Fail-before evidence

The fourth-audit negative tests were written and run against `2e351cd` before the application fixes.

| Suite | Result on `2e351cd` |
|---|---|
| `tests/fourthAuditRemediation.unit.test.ts` | 2 passed, 1 failed |
| `tests/fourthAuditRemediation.rules.mjs` | 3 passed, 4 failed |
| `tests/fourthAuditRemediation.persistence.mjs` with genuine Auth emulator ID tokens | 2 passed, 4 failed |

Failed cases: disabled self-update; pending self-update; owner rewrite of staff-invite email, role, and expiry; owner client create or revoke of staff invitations; sub-cent and string gift-card redemption amounts; missing ledger `amountCents`; missing staff-invitation server API.

The first FA-01 token-reuse check targeted disabled gift-card checkout, which already returned `503` for every caller. That check was corrected to reuse a previously issued token against gift-card redemption after disable.

Passing fail-before cases: active customer personal updates; disabled role or salon changes still denied; owner staff-invite reads; production gift-card purchasing disabled; cross-salon invitation API returned `404` because the endpoints did not yet exist.

## Fixes and after-fix evidence

### FA-01 — Disabled account enforcement

- Firestore self-updates now require `resource.data.status == 'active'` in addition to the personal-field allowlist.
- Disabled and pending accounts cannot write personal profile fields. Missing status fails closed.
- `updateOwnProfile` also rejects non-active accounts before the client write.
- Existing server endpoints already required `status == 'active'` for booking, gift cards, loyalty, AI, avatars, marketing, and notifications.
- Disable still revokes Auth sessions. A previously issued Auth emulator ID token returned `401` on reuse.
- Owner reactivation remains on `POST /api/admin/users/:uid/reactivate`. Password-reset recovery is unchanged.
- After fix: disabled and pending profile writes failed; an active customer could still update a name; reactivation restored access.

### FA-02 — Gift-card monetary integrity

- Redemption and audited adjustment convert amounts to integer cents before any balance change.
- Sub-cent, negative, zero, malformed, string, non-finite, and out-of-range amounts are rejected with `400`.
- The ledger stores both the dollar amount and `amountCents`. The card stores `currentBalance` and `currentBalanceCents`.
- Existing dollar-denominated records remain readable. Redemption derives cents from the stored dollar balance, so no live migration was required.
- Transactional updates, immutable redemption records, and idempotency keys are preserved. A `$10.25` redemption from `$100.50` left `$90.25` and replayed on retry.
- Production gift-card purchasing remains disabled. Checkout still returns `503` unless the loopback emulator flag is set.

### FA-03 — Staff invitation integrity

- Client create, delete, and owner update of `staffInvites` are denied. Invitees may still consume a matching pending invitation.
- Owners create, revoke, and reissue invitations through `/api/admin/staff-invites`. The server assigns salon, role, status, and a 14-day expiry.
- Reissue revokes a pending invitation and writes a new pending invitation. Cross-salon revoke and reissue return `404`.
- Create, revoke, and reissue are recorded in `staffInviteAudit`. Clients cannot write that collection.
- After fix: owner client rewrites failed; server create, revoke, and reissue succeeded; invitation email, role, salon, and expiry stayed immutable from the client.

## After-fix local results

| Suite | Result |
|---|---|
| Fourth-audit unit tests | 4 passed, 0 failed |
| `npm run test:security` | 52 passed, 0 failed |
| Independent remediation unit tests, including fourth-audit unit tests | Passed |
| Firestore rules | 167 passed; first-audit rules 8 passed; second-audit rules 13 passed; fourth-audit rules 7 passed |
| Storage rules | 4 passed |
| Auth emulator with genuine ID tokens | 4 passed |
| Second-audit Auth API | 16 passed, 0 failed |
| Third-audit Auth API | 10 passed, 0 failed |
| Fourth-audit Auth API | 6 passed, 0 failed |
| AI rules | 15 passed |
| Lint, AI, inventory, marketing, loyalty, secret scan, production audit, build | Passed |
| Hosted `verify` and `security` on `bfaac09` | Both SUCCESS; fourth-audit Auth API 6 passed, 0 failed |

Previous IA, SA, and TA remediations continued to pass in the existing suites.

## Remaining risks

- IA-14: `main` still requires zero approving reviews. Branch protection was not changed.
- Gift-card purchasing remains disabled until a real payment processor exists.
- The appointment overlap query still needs a committed `salonId` + `stylistId` + `date` composite index before production booking can be relied on.
- Unused legacy production enrollment links still need an authorized read-only inventory.
- Records missing `salonId` still fail closed pending a reviewed migration.
- Production IAM, backups, restore, `APP_URL`, residual avatar tokens, and Cloud Run proxy headers remain unverified.
- Independent verification of the updated release commit is still required.
- Passing local tests is not a release or security certification.

See `PRODUCTION_READINESS_CHECKLIST.md` for the read-only production review items. No production records were read or modified.
