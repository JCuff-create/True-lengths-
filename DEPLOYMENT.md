# Deployment and rollback

These instructions apply only after explicit approval. Do not deploy from this worktree while Firebase billing is unresolved. Use the Firestore emulator until billing is restored.

Worktree: `/Users/javencuff/Developer/true-lengths-security-audit`  
Branch: `security/commercial-audit-20261219`  
Named database: `ai-studio-truelengthssalon-3564fd68-a6c4-46b9-a5f3-006f83dc8618`  
Project: `massive-ridge-298sv`

Nothing in this file has been deployed.

## Compatibility checklist

Confirm these before any production change:

1. `firestore.rules`, `firestore.indexes.json`, the React client, and `server.ts` come from the same reviewed commit.
2. Customer signup calls `POST /api/enrollment/customer`. Client creates of customer profiles are denied.
3. Gift-card creates are denied to clients. Issuance happens only through the webhook, emulator pay path, or owner promotional API.
4. Customers read `publicStylists` or `GET /api/public/stylists`. They cannot read `stylists`.
5. Composite indexes exist for:
   - `appointments`: `salonId` + `status`
   - `appointments`: `customerId` + `salonId`
   - `giftCards`: `createdByUid` + `salonId`
   - `users`: the three salon/role/status composites already listed in `firestore.indexes.json`
6. `firebase-tools@16.0.1` requires Node 22+ and Java 25 for the Firestore emulator. CI in this worktree now requests Java 25.
7. `firebase.json` still points rules and indexes at the named database. CLI 13.35.1 previously failed `firebase deploy --only firestore:indexes` against that array form. Re-verify index deploy with CLI 16 in a non-production project before relying on it.
8. Production gift-card purchase needs a real payment processor plus `GIFT_CARD_WEBHOOK_SECRET`. The emulator pay route is loopback-only.

Local verification used in this worktree:

```bash
export JAVA_HOME=/Library/Java/JavaVirtualMachines/temurin-25.jdk/Contents/Home
npx tsc --noEmit
node --import tsx --test tests/*.test.ts
npm run test:security
npm run test:secrets
npm run audit:prod
npm run test:rules
npm run test:ai:rules
npm run build
```

## Pre-deploy, still local

1. Restore Firebase billing only with explicit authorization.
2. Create a booking link for `truelengths-main` after the new server is running. Existing customer profiles keep their current `salonId`.
3. Backfill `publicStylists` from `stylists` with the public field allowlist. Until that backfill finishes, signed-in customers fall back to `GET /api/public/stylists?salonId=...`.
4. Set `GIFT_CARD_WEBHOOK_SECRET` on the server. Do not put it in any `VITE_` variable.
5. Keep using emulators for rules and enrollment tests. Do not point `npm run test:rules` at the live project.

## Deploy order, after approval

1. Deploy indexes and wait until they are `READY`.
2. Deploy Firestore rules.
3. Deploy Storage rules only if they were part of the same review.
4. Deploy the Express server with Admin credentials and `GIFT_CARD_WEBHOOK_SECRET`.
5. Deploy the frontend that calls the enrollment, public stylist, and gift-card APIs.
6. Create salon booking links. Confirm a new customer cannot register without a link.
7. Confirm an existing customer can still sign in and remains on the original salon.
8. Confirm a customer cannot read `commissionRate`.
9. Confirm a gift card is not created until a signed webhook arrives.

Do not deploy rules before the matching client and server. Old clients still try to create customer profiles and gift cards directly, and those writes will fail closed.

## Rollback

If a deploy fails or isolation checks fail:

1. Restore the previously deployed Firestore rules and indexes from the last known-good release.
2. Redeploy the previous frontend and server together.
3. Leave newly created enrollment links unused; do not rewrite existing customer `salonId` values.
4. Disable gift-card checkout by removing `GIFT_CARD_WEBHOOK_SECRET` if issuance must stop immediately. Existing cards remain readable to their owners.

Local rollback of uncommitted work in this worktree only:

```bash
cd /Users/javencuff/Developer/true-lengths-security-audit
git restore .
```

Do not run restore, clean, or reset in the other checkouts.

## Blockers

- Firebase billing is unresolved. Production deploy, live index verification, and hosted listener checks were not run.
- No payment processor is integrated. Production gift-card purchase stays unavailable until a processor can send signed webhooks.
- `main` is unprotected. Required status checks are documented in `GITHUB_BRANCH_PROTECTION.md` and were not applied.
- Residual high-risk findings remain: Auth disable does not revoke sessions, Storage avatar reads stay broadly signed-in, and legacy documents without `salonId` still need a reviewed backfill.
- Do not merge or deploy until `verify` and `security` pass on the pull request and integration is approved.
- Legacy documents without `salonId` still need a reviewed backfill.
