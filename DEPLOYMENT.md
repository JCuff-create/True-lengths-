# Deployment, migration, and rollback

These instructions apply only after explicit approval. Do not deploy from this worktree while Firebase billing is unresolved. Use the Firebase emulators until billing is restored.

Worktree: `/Users/javencuff/Developer/true-lengths-security-audit`  
Branch: `security/commercial-audit-20261219`  
Named database: `ai-studio-truelengthssalon-3564fd68-a6c4-46b9-a5f3-006f83dc8618`  
Project: `massive-ridge-298sv`

Nothing in this file has been deployed. No live migration has been executed.

## Compatibility checklist

Confirm these before any production change:

1. `firestore.rules`, `storage.rules`, `firestore.indexes.json`, the React client, and `server.ts` come from the same reviewed commit.
2. Customer signup calls `POST /api/enrollment/customer`. Client creates of customer profiles are denied.
3. Gift-card creates are denied to clients. Production checkout is disabled until a real payment processor is integrated. Emulator pay remains loopback-only.
4. Customers read `publicStylists` or `GET /api/public/stylists`. They cannot read `stylists`.
5. Account disable and reactivate call `POST /api/admin/users/:uid/disable` and `POST /api/admin/users/:uid/reactivate`. Client Firestore status changes between `active` and `disabled` are denied.
6. Private avatars are stored at `users/{uid}/avatar` with no download token. Clients cannot read or write those objects. Authorized reads go through `GET /api/avatars/:uid`.
7. Explicitly public stylist images are stored at `public/stylists/{uid}/avatar` and remain publicly readable.
8. Composite indexes exist for:
   - `appointments`: `salonId` + `status`
   - `appointments`: `customerId` + `salonId`
   - `appointments`: `salonId` + `stylistId` + `date`
   - `staffInvites`: `email` + `salonId`
   - `staffInvites`: `salonId` + `email` + `status`
   - `giftCards`: `createdByUid` + `salonId`
   - `users`: the three salon/role/status composites already listed in `firestore.indexes.json`
9. `firebase-tools@16.0.1` requires Node 22+ and Java 25 for the Firestore emulator. CI requests Java 25.
10. `firebase.json` still points rules and indexes at the named database. Re-verify index deploy with CLI 16 in a non-production project before relying on it.
11. API rate limits use the Firestore collection `apiRateLimits` so multiple Cloud Run instances share one counter. The server sets `trust proxy` so the client address is taken from the load balancer.

Local verification used in this worktree:

```bash
export JAVA_HOME=/Library/Java/JavaVirtualMachines/temurin-25.jdk/Contents/Home
npx tsc --noEmit
node --import tsx --test tests/*.test.ts
npm run test:security
npm run test:secrets
npm run audit:prod
npm run test:rules
npm run test:storage
npm run test:auth
npm run test:ai:rules
npm run build
```

## Legacy salonId migration

Dry-run only, against a loopback emulator:

```bash
export FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
export GCLOUD_PROJECT=demo-truelengths-migrate
npm run migrate:salon-id:dry-run
```

Rules:

- Documents that already have an explicit `salonId` are kept.
- User profiles without `salonId` are always flagged ambiguous. The script never guesses and never assigns `truelengths-main`.
- Other documents are proposed only when every related record shares one explicit `salonId`.
- Conflicting or missing related ownership is flagged ambiguous.
- `--execute` is refused unless `FIRESTORE_EMULATOR_HOST` is loopback.
- Do not run this script against production. A live migration needs a reviewed plan and explicit approval.

If the dry-run reports ambiguous records, stop. Resolve ownership by hand from salon records. Do not backfill a default salon.

## Pre-deploy, still local

1. Restore Firebase billing only with explicit authorization.
2. Create a booking link for each live salon after the new server is running. Existing customer profiles keep their current `salonId`.
3. Backfill `publicStylists` from `stylists` with the public field allowlist. Until that backfill finishes, signed-in customers fall back to `GET /api/public/stylists?salonId=...`.
4. Re-upload stylist profile photos after deploy so public copies exist at `public/stylists/{uid}/avatar`. Old download-token URLs should be treated as residual until those objects are rewritten.
5. Keep production gift-card purchasing disabled. Do not set a processor webhook as a substitute for an integrated checkout.
6. Keep using emulators for rules, storage, Auth, and enrollment tests. Do not point those tests at the live project.
7. Run the legacy `salonId` dry-run on a staging export or emulator snapshot. Do not execute writes on production.
8. Confirm the appointment overlap index and staff-invitation uniqueness indexes are declared in `firestore.indexes.json`. Do not deploy indexes from this remediation pass.

## Index deployment, after separate approval

These commands are prepared only. Do not run them from this pass.

```bash
# Read-only: list current indexes for the named database.
npx firebase firestore:indexes --database ai-studio-truelengthssalon-3564fd68-a6c4-46b9-a5f3-006f83dc8618

# After explicit approval, deploy indexes only, then wait until every new index is READY.
npx firebase deploy --only firestore:indexes --project massive-ridge-298sv
```

Required new composites:

- `appointments`: `salonId` ASC, `stylistId` ASC, `date` ASC — booking and owner reschedule overlap queries
- `staffInvites`: `email` ASC, `salonId` ASC — stylist-removal cleanup
- `staffInvites`: `salonId` ASC, `email` ASC, `status` ASC — pending-invitation uniqueness

Production booking and invitation uniqueness must not be relied on until those indexes are `READY`. Emulator success is not production index evidence.

## Deploy order, after approval

1. Deploy indexes and wait until they are `READY`.
2. Deploy Firestore rules.
3. Deploy Storage rules from the same review.
4. Deploy the Express server with Admin credentials. Leave gift-card purchasing disabled.
5. Deploy the frontend that calls the enrollment, public stylist, avatar, account-access, and gift-card availability APIs.
6. Create salon booking links. Confirm a new customer cannot register without a link.
7. Confirm an existing customer can still sign in and remains on the original salon.
8. Confirm a customer cannot read `commissionRate`.
9. Confirm `GET /api/gift-cards/availability` reports purchasing disabled and checkout returns 503.
10. Confirm disabling a staff or customer account disables the Auth user and rejects the next ID-token refresh.
11. Confirm a signed-in user from another salon cannot read a private avatar.

Do not deploy rules before the matching client and server. Old clients still try to create customer profiles, gift cards, and account-status writes directly, and those writes will fail closed.

## Rollback

If a deploy fails or isolation checks fail:

1. Restore the previously deployed Firestore rules, Storage rules, and indexes from the last known-good release.
2. Redeploy the previous frontend and server together.
3. Leave newly created enrollment links unused; do not rewrite existing customer `salonId` values.
4. Keep gift-card checkout disabled. Existing cards remain readable to their owners.
5. If a migration write was approved and executed, restore the pre-migration export. Do not invent salon membership during rollback.
6. Re-enable Auth users only through the reviewed reactivate path or the Firebase console, and only for accounts that should regain access.

Local rollback of uncommitted work in this worktree only:

```bash
cd /Users/javencuff/Developer/true-lengths-security-audit
git restore .
```

Do not run restore, clean, or reset in the other checkouts. After this work is committed, roll back with `git revert` of the reviewed commit rather than discarding unrelated history.

## Blockers

- Firebase billing is unresolved. Production deploy, live index verification, and hosted listener checks were not run.
- Production gift-card purchase stays disabled until a real payment processor is integrated.
- `main` is protected. It requires the `verify` and `security` checks and one approving review. See `GITHUB_BRANCH_PROTECTION.md`.
- Legacy documents without `salonId` still need a reviewed dry-run against a non-production snapshot, then an approved live plan.
- Existing avatar objects that still carry download tokens remain readable until those objects are rewritten.
- Do not merge or deploy until `verify` and `security` pass on the pull request and integration is approved.
