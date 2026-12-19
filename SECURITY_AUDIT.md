# True Lengths security audit

This audit was performed in `/Users/javencuff/Developer/true-lengths-security-audit` on branch `security/commercial-audit-20261219`, starting from `85b30e333071fb8b8939b579b0414c5c8257b3fe`.

Other checkouts were not modified:

- `/Users/javencuff/Developer/True-lengths-` (`chore/overnight-hardening-20261215`)
- `/Users/javencuff/Developer/true-lengths-scalability` (`perf/scalability-20261215`)
- `/Users/javencuff/Developer/true-lengths-security` (`agent/security`)

The isolated dependency worktree is `/Users/javencuff/Developer/true-lengths-firebase-tools-upgrade` on `security/firebase-tools-upgrade-20261219`.

No production data was read or written. No rules, indexes, hosting, billing, or GitHub protection settings were changed. This report is part of the integration pull request for `security/commercial-audit-20261219`.

This report does **not** declare the application secure or ready for 100 salons.

## Outstanding findings resolved in this pass

| ID | Finding | Resolution |
|---|---|---|
| TL-17 | Customer registration hard-coded `truelengths-main` and let the client assign membership. | Server enrollment from a booking link or invitation. Client customer profile creates are denied. Existing profiles are preserved. |
| TL-18 | Gift cards were client-written with no payment confirmation. | Client creates denied. Cards issue only after HMAC webhook confirmation, emulator-only pay, or owner promotional issuance with audit logging. |
| TL-19 | Public stylist reads exposed `commissionRate` and other employee fields. | Customers and anonymous readers cannot read `stylists`. Public cards use an allowlist. Owners and staff keep the private collection. |
| TL-16 | `firebase-tools@13.35.1` carried critical/high development advisories. | Controlled upgrade to `16.0.1` in an isolated worktree, then the same pin in this worktree. `npm audit fix --force` was not used. |
| TL-20 | Rules, indexes, client, and server were not documented as a single deploy unit. | Compatibility checklist, deploy order, and rollback are in `DEPLOYMENT.md`. |
| TL-21 | `main` had no required status checks. | Exact check names and a proposed protection payload are in `GITHUB_BRANCH_PROTECTION.md`. Protection was not changed. |

Earlier findings TL-01 through TL-15 remain fixed in this worktree as previously recorded: salon-scoped reads/writes, owner promotion block, avatar/session hardening, invite cleanup, marketing scan caps, and production `npm audit`.

## Evidence

### Multi-tenant registration

- `firestore.rules` denies client customer profile creates. Staff creates still require a consumed salon-bound invite.
- `POST /api/enrollment/customer` assigns `salonId` from `salonEnrollmentLinks/{code}`. A client-supplied `salonId` is rejected.
- Existing profiles return `preserved: true` and keep their stored salon.
- Emulator checks with `salon-a` and `salon-b`:
  - each booking link enrolled a customer only into that salon
  - forged membership was rejected
  - a legacy `truelengths-main` customer kept that salon even when a salon-b link was presented
  - a customer invitation failed for the wrong email
  - a stylist could not create a booking link

### Gift card payment security

- Client gift-card creates fail, including previously allowed $100 cards.
- Checkout stores a pending payment and does not create a card.
- Webhook issuance requires HMAC SHA-256, matching amount, `USD`, salon, pending checkout, and a unique transaction id.
- Replay of the same transaction returns the original card and does not mint a second one.
- A salon-b confirmation cannot pay a salon-a checkout.
- Customers and the other salon owner cannot issue promotional cards. Owner promotional issuance writes `giftCardAudit`.
- Owner updates cannot raise `currentBalance` above `initialBalance`.
- Production purchase stays blocked until a processor can send signed webhooks. Emulator pay works only when `FIRESTORE_EMULATOR_HOST` is loopback.

### Stylist data privacy

Allowlisted public fields: `id`, `name`, `roleTitle`, `bio`, `avatar`, `rating`, `totalReviews`, `specialties`, `active`, `weeklyAvailability`, `salonId`, `updatedAt`.

- Unauthenticated and customer gets of `stylists/stylist1` fail.
- Unauthenticated gets of `publicStylists/stylist1` succeed and contain no `commissionRate`.
- `GET /api/public/stylists?salonId=salon-a` returned Salon A only and omitted `commissionRate` and `email`.
- The private `stylists/salon-a-stylist` document still stored `commissionRate: 0.62` for owner/staff use.

### Dependency security

`npm audit fix --force` was not run.

| Tree | `firebase-tools` | Full audit | Production audit |
|---|---|---|---|
| Security worktree before this upgrade | 13.35.1 | 20 issues, including 1 critical `tar` | 0 |
| Isolated upgrade worktree after `npm install --save-dev firebase-tools@16.0.1` | 16.0.1 | 17 issues remaining on the older lockfile from `85b30e3` | not the security worktree |
| Security worktree after the same pin | 16.0.1 | 7 moderate, 0 high, 0 critical | 0 |

The remaining 7 moderate findings are development-only transitive packages under `firebase-tools` (`glob`, `minimatch`, `archiver`, `exegesis`, `zip-stream`). They are not in the production dependency set. npm’s suggested “fix” of downgrading to `firebase-tools@13.11.2` was ignored.

Compatibility notes for 16.0.1:

- Requires Node 22+; CI already uses Node 22.
- Firestore emulator requires Java 25. Workflows in this worktree now request Temurin 25.
- Isolated worktree: `tsc`, 67 unit tests, build, and 142 rules tests passed on CLI 16.0.1 with Java 25.
- Security worktree after the pin: 73 unit tests, 152 rules tests, 15 AI emulator tests, and build passed.

### Deployment readiness

Rules, indexes, client, and server in this worktree were exercised together on the emulator. They are not live. See `DEPLOYMENT.md`.

Indexes added here:

- `appointments`: `customerId` + `salonId`
- `giftCards`: `createdByUid` + `salonId`

### GitHub security

- `main` is unprotected.
- Current hosted checks on `main`: workflow `CI`, job `verify`. SkillSpector job `scan` is path-filtered.
- This worktree adds workflow `Security`, job `security`.
- Required checks to configure after hosted runs succeed: `verify` and `security`. Do not require `scan` globally.
- Branch protection remains unapplied until explicit approval.

## Changed files

Modified:

- `.env.example`
- `.github/workflows/ci.yml`
- `firestore.indexes.json`
- `firestore.rules`
- `package.json`
- `package-lock.json`
- `server.ts`
- `src/App.tsx`
- `src/components/auth/WelcomeAuthView.tsx`
- `src/components/customer/LoyaltyGiftCards.tsx`
- `src/components/owner/StaffApprovalManager.tsx`
- `src/components/stylist/StylistSchedule.tsx`
- `src/context/AuthContext.tsx`
- `src/hooks/useSalonStore.ts`
- `src/lib/salonStore.ts`
- `src/server/avatarAuthorization.ts`
- `src/server/marketing.ts`
- `src/types.ts`
- `tests/avatarUpload.test.ts`
- `tests/firestore.rules.test.mjs`
- `tests/loyalty.persistence.mjs`

Added:

- `.github/workflows/security.yml`
- `DEPLOYMENT.md`
- `GITHUB_BRANCH_PROTECTION.md`
- `SECURITY_AUDIT.md`
- `scripts/secret-scan.mjs`
- `src/lib/publicStylist.ts`
- `src/server/avatarImage.ts`
- `src/server/enrollment.ts`
- `src/server/giftCards.ts`
- `src/server/publicStylists.ts`
- `src/server/rateLimit.ts`
- `tests/commercialSecurity.persistence.mjs`
- `tests/commercialSecurity.test.ts`
- `tests/securityRegression.test.ts`

## Test results

All commands were re-run in the security worktree on 2026-12-19 before the integration commit. Emulator tests refused non-loopback Firestore hosts.

| Command | Result |
|---|---|
| `npx tsc --noEmit` | Passed |
| `node --import tsx --test tests/*.test.ts` | 73 passed, 0 failed |
| `npm run test:security` | 12 passed, 0 failed |
| `npm run test:secrets` | Passed |
| `npm run audit:prod` | 0 vulnerabilities |
| `npm audit --audit-level=high` | 7 moderate development-only findings |
| `npm run build` | Passed |
| `npm run test:rules` on `demo-truelengths-rules` | 152 passed, 0 failed |
| `npm run test:ai:rules` on `demo-truelengths-ai` | 15 passed, 0 failed |

Unauthorized operations rejected in the two-salon suite include forged enrollment membership, reused or mismatched invitations, unsigned gift-card webhooks, amount/salon mismatches, duplicate transaction reuse, customer promotional issuance, cross-salon promotional issuance, customer reads of private stylist documents, and client gift-card creates.

Not run: browser verification. This worktree has no `.env.local`, and the running dev server belongs to the overnight checkout.

## Unresolved issues

Critical open exploits from this remediation pass: none remaining in the emulator evidence. Gift-card minting, hard-coded enrollment, and public `commissionRate` reads are closed in this worktree.

High-risk residual items that still block production deploy and merge approval:

1. Disabling a Firestore profile still does not disable the Firebase Auth user or revoke refresh tokens.
2. Storage rules still allow signed-in reads of avatar objects. Public download tokens also bypass Storage rules.
3. Legacy documents without `salonId` remain hidden from list queries. Direct gets of missing `salonId` still map only to `truelengths-main`.
4. Gift-card purchase in production has no payment processor. Issuance fails closed without a signed webhook, so this is a commercial blocker rather than a client minting bypass.

Other residual items:

5. `publicStylists` needs a reviewed backfill before customer listeners can rely on that collection alone. The public API fallback covers the gap after the new server is deployed.
6. API rate limits remain in-process.
7. Seven moderate development advisories remain under `firebase-tools@16.0.1`.
8. Catalog and appointment queries need the matching indexes deployed and READY.
9. Firebase billing is unresolved.

## Deployment blockers

- Do not deploy without explicit approval.
- Do not deploy until Firebase billing is restored.
- Do not deploy rules before the matching client and server.
- Production gift cards need a processor and `GIFT_CARD_WEBHOOK_SECRET`.
- `publicStylists` should be backfilled, or customers must reach the new public stylist API.
- Confirm `verify` and `security` on the pull request before requiring those checks.
- Do not change GitHub protection until explicit approval.
- Do not merge into `main` or deploy to production until mandatory checks pass, residual high-risk findings are reviewed, and integration is approved.
- Do not treat emulator success as production readiness for 100 salons.

## Rollback

See `DEPLOYMENT.md`. This worktree was not merged or deployed.
