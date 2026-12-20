# Independent audit remediation — PR #23

This report covers the six confirmed critical and high-risk findings from `INDEPENDENT_SECURITY_AUDIT.md`. It does not declare the application secure or ready for a 100-salon pilot.

| Item | Value |
|---|---|
| Branch | `security/commercial-audit-20261219` |
| Pull request | https://github.com/JCuff-create/True-lengths-/pull/23 |
| Baseline commit | `46b4137baeb903175c3c4b6358b721f029ea438f` |
| Production writes | None |
| Merge / deploy | Not performed |
| Gift-card purchasing | Remains disabled outside the loopback emulator |

## Fail-before evidence

Regression tests were added first and run against the unfixed PR head.

- `node --import tsx --test tests/independentRemediation.test.ts`: 8 failed, 1 passed. The passing case was the already-disabled production gift-card checkout.
- Firestore emulator `tests/independentRemediation.rules.mjs`: 8 failed, 0 passed.

Observed failures included foreign avatar URLs treated as authenticated APIs, `X-Forwarded-Host` in stored avatar URLs, invite enrollment with a missing token email, foreign-salon and inactive stylist bookings, client gift-card balance restoration, and default-salon access for records without `salonId`.

## Fixes

### IA-01 Authentication token protection

- Private avatar detection now requires a same-origin or application-relative `/api/avatars/:uid` route.
- Authenticated fetches use the relative API path, `redirect: 'error'`, and same-origin credentials only.
- Stored avatar references are limited to empty values, `/api/avatars/:uid`, Unsplash HTTPS images, or public stylist Storage URLs without download tokens.
- Firestore rules reject foreign avatar API URLs.

### IA-02 Customer invitation security

- Invite enrollment requires a verified email that matches the invitation.
- Missing email claims, unverified emails, mismatches, expired invitations, and unknown enrollment types are rejected.
- New invitations expire after 14 days.

### IA-03 Appointment isolation

- Client appointment creates are denied.
- `POST /api/appointments` checks active salon membership, stylist salon and active status, service eligibility, catalog price, working hours, and overlapping bookings inside a transaction.
- Rules still require explicit salon membership for appointment reads, lists, updates, and deletes.

### IA-04 Gift card accounting

- Client gift-card updates and deletes are denied, including owner balance restoration.
- Staff redemption writes an immutable `giftCardRedemptions` record and updates the balance in one transaction.
- Owner adjustments require a reason and write `giftCardAudit`.
- Production purchasing remains disabled.

### IA-05 Trusted host validation

- Private avatar URLs no longer use `X-Forwarded-Host`, `X-Forwarded-Proto`, or the request Host header.
- URLs use configured `APP_URL` when it is a trusted origin, otherwise the application-relative `/api/avatars/:uid` route.

### IA-06 Legacy salon membership

- Rules and inventory helpers no longer default missing `salonId` to `truelengths-main`.
- Authorization fails closed when membership is missing.
- Historical records are preserved.
- Reviewed migration steps are in `docs/legacy-salon-membership-migration.md`. No live migration was run.

## After-fix evidence

- Remediation unit tests: 9 passed, 0 failed.
- Existing Firestore rules suite: 167 passed, 0 failed.
- Remediation rules suite: 8 passed, 0 failed.
- Full local suite also passed: lint, AI, inventory, restock, marketing, loyalty, availability, avatar, password reset, stylist directory, security, secrets, production audit, storage rules, Auth emulator, AI rules, and production build.

## Remaining risks

- Medium and low independent-audit findings IA-07 through IA-20 were outside this six-item remediation.
- Existing invitations issued before this change have no `expiresAt` and remain usable until consumed or revoked.
- Booking links remain reusable, matching the earlier medium finding IA-11.
- Records that still lack `salonId` become inaccessible until a reviewed migration assigns membership.
- Production `APP_URL` must be set to the canonical Cloud Run origin before relying on absolute avatar URLs.
- Gift-card purchasing stays disabled until a payment processor is integrated.
- The orphaned stylist Auth account and any remaining production data issues were not changed in this pass.
- Passing tests is not a declaration that the application is secure.
