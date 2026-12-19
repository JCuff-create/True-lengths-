# True Lengths security audit

This audit was performed in `/Users/javencuff/Developer/true-lengths-security-audit` on branch `security/commercial-audit-20261219`, starting from `85b30e333071fb8b8939b579b0414c5c8257b3fe`. Pull request: https://github.com/JCuff-create/True-lengths-/pull/23

Other checkouts were not modified:

- `/Users/javencuff/Developer/True-lengths-` (`chore/overnight-hardening-20261215`)
- `/Users/javencuff/Developer/true-lengths-scalability` (`perf/scalability-20261215`)
- `/Users/javencuff/Developer/true-lengths-security` (`agent/security`)

The isolated dependency worktree is `/Users/javencuff/Developer/true-lengths-firebase-tools-upgrade` on `security/firebase-tools-upgrade-20261219`.

No production data was read or written. No rules, indexes, hosting, billing, or GitHub protection settings were changed. No live migration was executed. This report does **not** declare the application secure or ready for 100 salons.

## Launch blockers addressed in this pass

| ID | Finding | Resolution |
|---|---|---|
| TL-22 | Disabling a Firestore profile left the Firebase Auth user enabled and did not revoke refresh tokens. | Owner disable/reactivate now run on the server. Disable sets Firestore `disabled`, disables the Auth user, and calls `revokeRefreshTokens`. APIs verify ID tokens with revocation checks. Disabled sign-in returns `This account is disabled.` Client Firestore writes can no longer flip `active`/`disabled`. |
| TL-23 | Storage rules allowed any signed-in user to read avatar objects, and uploads issued download tokens that bypassed rules. | Private objects at `users/{uid}/avatar` deny client read/write. Uploads no longer issue download tokens. Private images are served by `GET /api/avatars/:uid` after salon and role checks. Explicit public stylist images live at `public/stylists/{uid}/avatar` and remain publicly readable. |
| TL-24 | Legacy documents missing `salonId` had no reviewed migration path, and a default salon assignment would hide ambiguous ownership. | `scripts/migrate-legacy-salon-id.mjs` is dry-run by default, refuses non-loopback hosts, never assigns `truelengths-main`, and flags users without `salonId` plus conflicting related records as ambiguous. |
| TL-25 | API rate limits were in-process and would not hold across Cloud Run instances. | Limits now use Firestore transactions on `apiRateLimits`. The server sets `trust proxy`. Store failures fail closed with 503. |
| TL-26 | Production gift-card checkout could still create pending payments without a processor. | Checkout and the purchase UI stay disabled unless the server is on a loopback emulator. Production checkout returns 503 and does not create a pending payment. |
| TL-27 | Deployment notes conflicted with residual findings and local rollback still assumed uncommitted work. | `DEPLOYMENT.md` now lists the matching rules/client/server unit, dry-run migration rules, deploy order, and rollback, including committed-work revert guidance. |

Earlier findings TL-01 through TL-21 remain fixed in this worktree as previously recorded.

## Evidence

### Auth disable, revocation, and session enforcement

- `POST /api/admin/users/:uid/disable` is owner-only, same-salon, and refuses self or owner targets.
- Emulator Auth suite `npm run test:auth`: 4 passed. Another salon owner received 404. A customer received 403. Owner disable set `disabled: true`, updated `tokensValidAfterTime`, and `assertActiveSession` failed. Reactivate restored Auth and the session.
- Browser E2E on `http://127.0.0.1:3002` against loopback emulators: Owner A disabled Stylist A from Staff Access Management. Auth user `e2e-stylist-a` became `disabled: true` with Firestore `status: disabled`. Stylist A sign-in then showed `This account is disabled.` Owner A reactivated the same account; Auth returned to enabled and Firestore `status: active`.
- Firestore rules now reject client updates that change status between `active` and `disabled`. Pending stylist approval (`pending` → `active`) remains allowed.

### Private avatar storage

- `storage.rules` deny client read/write of `users/{userId}/avatar`.
- `npm run test:storage`: 4 passed. Signed-in users could not read or write private avatars. Unauthenticated reads of `public/stylists/stylist-a/avatar` succeeded. Client writes of the public path failed.
- `GET /api/avatars/e2e-customer-a` without a token returned 401.
- Persistence checks: anonymous readers received the public stylist image; a salon-b customer received 403 for a salon-a private avatar; the account holder and a same-salon stylist received 200.
- Residual: avatar objects uploaded before this change may still carry download tokens until those objects are rewritten.

### Legacy salonId dry-run

Emulator dry-run scanned 17 documents and wrote 0:

- 14 kept an existing explicit `salonId`
- `appointments/legacy-apt` was proposed `salon-a` because related customer and stylist records share that salon
- `users/legacy-missing-salon` was ambiguous: user profiles without `salonId` are never auto-assigned
- `appointments/legacy-conflict` was ambiguous because related records belong to different salons
- No plan item was assigned `truelengths-main`
- Exit code 2 because ambiguous records remain
- Running the script without `FIRESTORE_EMULATOR_HOST` refused to scan production and exited 1

`--execute` was not used.

### Distributed rate limiting

- Two limiter instances sharing one Firestore counter allowed two requests from `203.0.113.10` and rejected the third with 429.
- Client reads and writes of `apiRateLimits` failed closed.

### Gift-card purchasing

- Production-mode handlers returned `purchaseEnabled: false` and checkout 503 without creating a pending payment.
- The loopback E2E server reported emulator checkout available for local testing only. That path remains unavailable outside the emulator.
- Owner promotional issuance is unchanged and still audited.

### Browser E2E, two salons

Loopback Auth, Firestore, and Storage emulators; app on port 3002. Overnight servers on 3000/3001 were left untouched.

| Account | Result |
|---|---|
| `customer-a@e2e.truelengths.test` | Signed in as Customer A. Booking listed `Salon A Silk Press` and `Stylist A` only. |
| `stylist-a@e2e.truelengths.test` | Signed in to the stylist portal with bio `Stylist A at salon-a`. Salon B names were absent. After disable, sign-in failed. |
| `owner-a@e2e.truelengths.test` | Dashboard showed 1 client. Staff manager listed Stylist A and Customer A only. Disable and reactivate succeeded. |
| `customer-b@e2e.truelengths.test` | Booking listed `Salon B Silk Press` and `Stylist B` only. Salon A text was absent. |
| `stylist-b@e2e.truelengths.test` | Portal showed Stylist B and `salon-b`. Salon A names were absent. |
| `owner-b@e2e.truelengths.test` | Dashboard showed 1 client. Staff manager listed Stylist B and Customer B only. |

### Multi-tenant registration, gift cards, stylist privacy, dependencies

These remain as previously recorded: server enrollment, payment-gated issuance after webhook/emulator/promotional paths, public stylist allowlist, and `firebase-tools@16.0.1`. Production `npm audit --omit=dev --audit-level=high` reported 0 vulnerabilities. Full audit still reports 7 moderate development-only findings under `firebase-tools`. `npm audit fix --force` was not used.

## Test results

Commands re-run in the security worktree on 2026-12-19. Emulator tests refused non-loopback hosts.

| Command | Result |
|---|---|
| `npx tsc --noEmit` | Passed |
| `node --import tsx --test tests/*.test.ts` | 79 passed, 0 failed |
| `npm run test:security` | 18 passed, 0 failed |
| `npm run test:secrets` | Passed |
| `npm run audit:prod` | 0 vulnerabilities |
| `npm audit --audit-level=high` | 7 moderate development-only findings |
| `npm run build` | Passed |
| `npm run test:rules` on `demo-truelengths-rules` | 157 passed, 0 failed |
| `npm run test:storage` on `demo-truelengths-storage` | 4 passed, 0 failed |
| `npm run test:auth` on `demo-truelengths-auth` | 4 passed, 0 failed |
| `npm run test:ai:rules` on `demo-truelengths-ai` | 15 passed, 0 failed |
| Browser E2E, two salons, customer/stylist/owner | Passed on loopback emulators |

## Remaining blockers

These still block production deploy, merge, and any claim of 100-salon readiness:

1. Firebase billing is unresolved. Production deploy, live index verification, and hosted listener checks were not run.
2. Production gift-card purchase stays disabled until a real payment processor is integrated.
3. Legacy documents without `salonId` still need a reviewed dry-run against a non-production snapshot, then an approved live plan. Ambiguous records must be resolved by hand.
4. Existing avatar objects that still carry download tokens remain readable until those objects are rewritten.
5. `publicStylists` still needs a reviewed backfill before customer listeners can rely on that collection alone.
6. Catalog and appointment queries need the matching indexes deployed and READY.
7. `main` is unprotected. Required checks `verify` and `security` were not applied.
8. Seven moderate development advisories remain under `firebase-tools@16.0.1`.
9. This worktree has emulator evidence only. That is not production evidence for 100 salons.

Do not merge, deploy, change production data, execute a live migration, or change GitHub protection without explicit approval.

## Rollback

See `DEPLOYMENT.md`. This worktree was not merged or deployed.
