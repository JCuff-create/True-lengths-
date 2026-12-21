# Second independent audit remediation — PR #23

This report covers the P0 and practical P1 findings from `SECOND_INDEPENDENT_SECURITY_AUDIT.md`. It does not declare the application secure, ready for a single-salon pilot, or ready for 100 salons.

| Item | Value |
|---|---|
| Branch | `security/commercial-audit-20261219` |
| Pull request | https://github.com/JCuff-create/True-lengths-/pull/23 |
| Baseline commit | `41bc68b2b379d1aae5fb4355eb6fd3165f09d407` |
| Source of truth | Second independent audit report, used read-only |
| Production writes | None |
| Merge / deploy | Not performed |
| Branch protection | Unchanged |
| Gift-card purchasing | Remains disabled unless a non-production emulator flag is set |

## Fail-before evidence

The second-audit negative tests were copied into this worktree and run against `41bc68b` before any application fix.

| Suite | Result on `41bc68b` |
|---|---|
| `tests/secondIndependentAudit.unit.test.ts` | 5 passed, 4 failed |
| `tests/secondIndependentAudit.rules.mjs` | 9 passed, 4 failed |
| `tests/secondIndependentAudit.persistence.mjs` with real Auth emulator ID tokens | 13 passed, 3 failed |

Failed cases: legacy invite without `expiresAt`; unverified booking-link enrollment; reusable booking link; IP-only rate-limit key; stylist rewrite of another public card; owner rewrite of booked price; owner reassignment to a foreign stylist; unverified staff invite consume; gift-card retry debit.

## Fixes and after-fix evidence

### 1. Verified email for staff invitations (SA-01)

- Firestore rules require `request.auth.token.email_verified == true` to read or consume a pending staff invite and to create the pending stylist profile.
- Staff signup creates the Auth account, sends verification, and consumes the invite only after the email is verified.
- After fix: `unverified staff invitee cannot consume a pending invite` passed.

### 2. Expired and non-expiring legacy invites (SA-04)

- Customer invitations without `expiresAt` fail closed.
- New staff invitations receive a 14-day expiry. Rules reject missing or elapsed staff-invite expiry.
- After fix: `legacy invitations without expiresAt must not remain usable` passed.

### 3. Customer enrollment links (SA-03)

- Booking-link enrollment requires a verified email.
- New booking links expire after 7 days, are single-use, and can be revoked by the owning salon owner.
- Public booking-link reads return only the salon display name. They do not return private salon records.
- After fix: unverified booking-link enrollment and booking-link reuse tests passed in unit and Auth-emulator API suites.

### 4. Atomic gift-card redemption idempotency (SA-05)

- Redemptions persist an optional idempotency key and replay the original result.
- Identical retries from the same staff actor within 30 seconds return the original debit instead of charging again.
- After fix: `retried gift card redemption without an idempotency key must not debit twice` passed. Concurrent overspend remained blocked.

### 5. Unauthorized gift-card balance increases (SA-06)

- Owner adjustments may decrease a remaining balance with an audit reason. Increases are rejected.
- Client gift-card writes remain denied.
- After fix: increase-to-restore attempts return 409. Purchasing remains disabled outside the explicit emulator flag.

### 6–7. Appointment ownership, pricing, stylist assignment, and server-side changes (SA-02, IA-09)

- Client appointment updates cannot change `customerId`, `stylistId`, `serviceId`, `price`, or `salonId`.
- Owner reschedule and reassignment go through `POST /api/appointments/:appointmentId`, which rechecks salon membership, stylist eligibility, catalog price, hours, and overlap.
- Reminder writes now update only `reminderSent`.
- After fix: owner price rewrite and foreign-stylist reassignment rules tests passed.

### 8. Emulator configuration in production (IA-15)

- Production startup refuses emulator environment variables.
- Emulator gift-card pay requires `NODE_ENV !== 'production'`, a loopback Firestore emulator, and `ALLOW_EMULATOR_GIFT_CARD_PAY=1`.
- After fix: `production runtime rejects emulator configuration` passed. Production checkout remains fail closed.

### 9. Stylist public profile modifications (IA-07)

- A stylist may write only `publicStylists/{ownUid}`. Owner writes remain salon-scoped.
- After fix: `stylist cannot rewrite another stylist public card` passed.

### 10. Per-account and IP rate limits (IA-12)

- Authenticated routes consume a verified UID bucket and a higher IP bucket.
- Unauthenticated routes remain IP-keyed.
- Production still trusts one proxy hop. Cloud Run forwarded-header behavior remains unverified.
- After fix: a second authenticated user on the same IP is no longer blocked by the first user's bucket.

### 11. GitHub workflow token permissions (SA-07)

- `ci.yml` and `security.yml` now set `permissions: contents: read`.

### 12. AI access for profiles missing active status (SA-08)

- AI authorization requires `status === 'active'` for every role.
- After fix: a customer profile with no status is rejected with 403.

### 13–14. Independent negatives in CI and genuine Auth emulator tokens

- Second-audit unit, rules, and Auth-emulator API tests are required by `verify` and `security`.
- `tests/accountAccess.emulator.mjs` now signs in through the Auth emulator and sends real ID tokens.
- The second-audit persistence suite continues to use `accounts:signInWithPassword`.

### 15. Previously verified security fixes

The first-audit remediations remain in place: avatar token protection, verified customer invites, denied client appointment creates, denied client gift-card writes, trusted avatar host handling, and fail-closed missing `salonId`. After this pass those suites still passed.

## After-fix local results

| Suite | Result |
|---|---|
| Second-audit unit tests | 9 passed, 0 failed |
| Pilot remediation unit tests | 6 passed, 0 failed |
| `npm run test:security` | 48 passed, 0 failed, including leftover local release-correction tests |
| Firestore rules | 167 passed; first-audit rules 8 passed; second-audit rules 13 passed |
| Storage rules | 4 passed |
| Auth emulator with genuine ID tokens | 4 passed |
| Second-audit Auth API | 16 passed, 0 failed |
| AI rules | 15 passed |
| Lint, secret scan, production audit, build | Passed |

## Remaining risks

- IA-14: `main` still requires zero approving reviews. Branch protection was not changed.
- Gift-card purchasing remains disabled until a real payment processor exists.
- Records missing `salonId` still fail closed pending a reviewed migration.
- Production backups, restore, IAM, `APP_URL`, residual avatar tokens, and Cloud Run proxy headers remain unverified in this pass.
- Independent verification of the updated release commit is still required.
- Passing local tests is not a release or security certification.
