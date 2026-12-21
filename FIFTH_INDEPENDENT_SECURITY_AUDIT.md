# Fifth independent security audit — True Lengths

This is an independent fifth-round assessment of pull request 23 after the fourth-audit remediations. It does **not** declare the application secure.

| Item | Value |
|---|---|
| Assessment date | 2026-12-20 |
| Target | PR [#23](https://github.com/JCuff-create/True-lengths-/pull/23), `security/commercial-audit-20261219` |
| Commit audited | `ce0fb9e65f8bb162bb2af858dedf0c150b09ba2c` (`Record hosted verify and security success for the fourth-audit remediations.`) |
| Isolated worktree | `/Users/javencuff/Developer/true-lengths-fifth-independent-audit-20261220` |
| Worktree state | Detached HEAD at the target commit |
| Frameworks | OWASP ASVS, OWASP Top 10, OWASP API Security Top 10 |
| Application source | Unchanged |
| Production writes, merge, deploy | None |

Other checkouts were left in place, including the dirty development worktree at `/Users/javencuff/Developer/True-lengths-` on `chore/overnight-hardening-20261215` (`85b30e3`), and the first- through fourth-audit worktrees. No production resources, customer data, billing, Auth accounts, or GitHub protection settings were modified. PR #23 was not merged.

Hosted `verify` and `security` checks on this commit were `SUCCESS`. Those results were treated as incomplete evidence.

## 1. Exact commit audited

The open PR 23 head at assessment time was `ce0fb9e65f8bb162bb2af858dedf0c150b09ba2c`. The SHA was resolved and recorded before testing.

| Round | Commit | Report |
|---|---|---|
| First | `46b4137` | `INDEPENDENT_SECURITY_AUDIT.md` |
| Second | `41bc68b` | `SECOND_INDEPENDENT_SECURITY_AUDIT.md` |
| Third | `cfbef20` | `THIRD_INDEPENDENT_SECURITY_AUDIT.md` |
| Fourth | `2e351cd` | `FOURTH_INDEPENDENT_SECURITY_AUDIT.md` |
| Fourth-audit remediation | `bfaac09` then `ce0fb9e` | `FOURTH_AUDIT_REMEDIATION.md` |

This fifth audit re-examined the remediated head independently. Passing existing CI tests was not treated as proof that a fix is effective.

## 2. Executive summary

The three confirmed fourth-audit findings held under independent negative tests on this commit:

- Disabled, pending, and missing-status accounts cannot write personal profile fields. Disable still revokes a genuine Auth emulator token. Reactivation restores access.
- Gift-card redemption and adjustment accept only positive whole-cent amounts. Ledger cents, stored balance, and delayed keyed retries stayed consistent.
- Client create, rewrite, revoke, and delete of staff invitations are denied. Owners create, revoke, and reissue invitations through the server API. Invitation email, role, salon, and expiry stayed immutable from the client.

Previous critical, high, and medium remediations from the first through fourth audits also held in this pass: avatar token protection, invite email verification, cross-salon isolation, gift-card client-write denial, trusted avatar origins, explicit salon membership, verified staff invitations, owner reassignment controls, concurrent enrollment, public registration, delayed gift-card retries, and legacy credential expiry.

Those remediations are necessary and not sufficient. Independent tests that assert the secure outcome still failed for concurrent staff-invitation reissue. Two simultaneous reissue requests both returned `200` and left two pending invitations for the same email. That race reproduced in 8/8 independent trials.

Functional verification on isolated emulators completed the requested customer, stylist, and owner workflows, with several release-quality defects: customer appointment dates render one local day early, the stylist schedule is labeled “Today’s” but is not date-filtered, and post-verification sign-in can stall until reload.

Live backups, point-in-time recovery, delete protection, IAM, production `APP_URL`, residual avatar download tokens, Cloud Run header handling, and a reviewed production `salonId` migration were not inspected and are **UNVERIFIED**. Production access was not requested and was not used.

**Application security: NO-GO.**  
**Controlled single-salon pilot: NO-GO.**  
**Commercial multi-salon deployment: NO-GO.**

## 3. Requested verification results

| Requested check | Result |
|---|---|
| FA-01 disabled and pending profile-write denial | **Held.** Independent rules 17/17. Disabled, pending, and missing-status personal writes failed. An active customer could still update a name. Disabled accounts could not cancel. APIs denied disabled, pending, and legacy book, redeem, and AI. Disable revoked a genuine token (`401`). Reactivation restored booking. |
| FA-02 integer-cent gift-card integrity | **Held.** Sub-cent, string, zero, negative, and malformed amounts were rejected. `$10.25` from `$100.50` left `$90.25` with matching cents. `$0.01` redemption succeeded. Sub-cent adjustment returned `400`. Restore returned `409`. A 31-second keyed retry replayed. Concurrent `$60`/`$60` against `$100` produced one success and balance `40`. Production checkout returned `503`. |
| FA-03 server-only staff invitations | **Partially held.** Client create, rewrite, revoke, and delete failed. Server create, revoke, and sequential reissue succeeded. Cross-salon revoke and reissue returned `404`. A revoked invitation could not be consumed. Concurrent revoke-versus-consume held in this run. Concurrent reissue left two pending invitations (FA-04). |
| Previous critical, high, and medium findings | **Held** in independent negatives and existing suites. See section 8. |
| Concurrent operations | **Held** for enrollment, overlapping bookings, gift-card overspend, and revoke-versus-consume. **Failed** for concurrent staff-invite reissue. |
| Authorization boundaries | **Held** for cross-salon appointments, formulas, gift cards, inventory, avatars, disable, booking, and invitation management. |
| Monetary integrity | **Held** for whole-cent redemption, ledger cents, idempotency, and disabled production purchasing. |
| Invitation security | **Held** for client immutability, expiry, revoke, and consume. **Failed** for concurrent reissue uniqueness. |
| Disabled account enforcement | **Held** for profile writes, appointment reads, booking, gift cards, AI, avatars, and token revocation. |
| Isolated emulators and genuine tokens | **Used.** Independent API tests signed in through Auth emulator `accounts:signInWithPassword` and verified tokens with `verifyIdToken(..., true)`. Fixture bearer strings were not used as credentials. |

## 4. Confirmed vulnerabilities by severity

Findings below were reproduced locally with synthetic data. Theoretical risks, operational blockers, functional defects, and optional improvements are listed separately.

No new Critical or High confidentiality or privilege-escalation break was confirmed on this commit.

### Medium

#### FA-04 — Concurrent staff-invitation reissue can mint two live pending invitations

**Severity:** Medium  
**OWASP:** A04 Insecure Design, API6 Unrestricted Access to Sensitive Business Flows  
**Status:** Confirmed with genuine Auth emulator ID tokens  
**Pilot impact:** Medium. An owner double-submit or two concurrent reissue requests can leave two usable stylist invitation codes for the same email. Revoking or consuming one code does not automatically retire the other.  
**Multi-salon impact:** Medium. The race stays inside the owner’s salon. Cross-salon reissue remained `404`. The leftover credential still requires a verified matching email and creates a pending stylist, not an owner.

```114:156:src/server/staffInvites.ts
  const reissueInvite: RequestHandler = async (req, res) => {
    // ...
    const previous = (await previousRef.get()).data();
    // ...
    const batch = options.db.batch();
    if (previous.status === 'pending') {
      batch.update(previousRef, {
        status: 'revoked',
        revokedByUid: owner.uid,
        reissuedAs: id,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    batch.set(options.db.doc(`staffInvites/${id}`), {
      // ...
      status: 'pending',
```

Reissue reads the previous invitation, then writes a non-transactional batch. Two concurrent callers can both observe `pending`, both revoke the same document, and both insert a new pending invitation. Sequential reissue still works. Client invitation writes remain denied.

**Evidence**

Independent persistence check `FA-03 concurrent reissue leaves at most one pending invitation for the original email` failed: `pending invites=2 statuses=200,200`.

A separate 8-trial race against the same handler produced:

```text
{"i":0,"statuses":[200,200],"pending":2}
...
SUMMARY races=8 doublePending=8
```

Existing fourth-audit API tests cover sequential create, revoke, and reissue. They do not cover concurrent reissue.

**Remediation:** Reissue inside a transaction that fails if the previous invitation is no longer the unique pending credential for that salon and email. Reject a second pending invitation for the same salon and email. Keep the audit trail.

#### IA-14 — `main` still requires zero approving reviews

**Severity:** Medium as a release-control gap; recorded here because it remains open  
**OWASP:** A08 Software and Data Integrity Failures  
**Status:** Confirmed by GitHub API read on 2026-12-20

`GET /repos/JCuff-create/True-lengths-/branches/main/protection` returned required checks `verify` and `security`, `enforce_admins: true`, force pushes and deletions disabled, and `required_approving_review_count: 0`.

`GITHUB_BRANCH_PROTECTION.md` in this commit still says `main` is unprotected. That statement is stale. Protection was inspected only; it was not changed.

**Remediation:** Require at least one approving review, dismiss stale reviews, and keep `verify` and `security` required. Update the stale docs.

### Low

#### IA-16 — Public catalog documents remain readable by ID across salons

**Severity:** Low  
**Status:** Confirmed by rules review. Existing tests still encode public `get` as intended.

`services`, `publicStylists`, `gallery`, `loyaltyRewards`, and `salons` allow `get: if true`. List operations are salon-scoped. Exposed fields are catalog or public-card data. Commission reads of confidential `stylists` records remained staff-only and salon-scoped in this pass.

#### IA-18 — Health endpoint is unauthenticated

**Severity:** Low  
**Status:** Confirmed by code review and a local `GET /api/health`

The local server returned service identity and version. This discloses no secrets.

#### IA-19 — Application security headers are still absent

**Severity:** Low  
**Status:** Confirmed by code review and local response headers

`server.ts` does not set Content-Security-Policy, `X-Frame-Options` / `frame-ancestors`, `Referrer-Policy`, or HSTS. A local `HEAD /` on the audit server returned none of those headers.

#### IA-20 — Development dependency advisories under `firebase-tools`

**Severity:** Low for production runtime; Medium for CI and developer machines  
**Status:** Confirmed by `npm audit` on this commit

- `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities
- Full `npm audit`: 7 moderate findings under `firebase-tools` (`glob` / `minimatch` / `archiver`)
- `npm audit fix --force` would downgrade `firebase-tools` and was not run

## 5. Fourth-audit remediations independently verified

### FA-01 — Disabled account enforcement: held

```245:245:firestore.rules
        || (isSelf(userId) && resource.data.status == 'active' && safePersonalUpdate());
```

Self-updates now require an active profile in addition to the personal-field allowlist. `updateOwnProfile` also rejects a non-active account before the client write.

Independent rules checks confirmed that disabled, pending, and missing-status accounts cannot update personal fields, and that an active customer can still update a name. Independent API checks confirmed that disabled, pending, and legacy accounts cannot book, redeem, or use AI; that disable revokes a genuine token; and that reactivation restores access. Owner UI disable of Stylist A set Firestore `status: disabled` and Auth `disabled: true`. Owner UI reactivation restored `status: active` and Auth enabled.

### FA-02 — Gift-card monetary integrity: held

```17:21:src/server/money.ts
export function parsePositiveCents(value: unknown, maximum = MAX_GIFT_CARD_CENTS): number | null {
  const cents = dollarsToCents(value);
  if (cents == null || cents < 1 || cents > maximum) return null;
  return cents;
}
```

Redemption and adjustment convert amounts to integer cents before any balance change. Independent unit and API checks rejected sub-cent, string, zero, negative, and malformed amounts. Whole-cent redemption wrote matching ledger `amountCents` and card `currentBalanceCents`. Production checkout remained disabled.

### FA-03 — Staff invitation integrity: held for the originally reported client-write issue

```477:487:firestore.rules
    match /staffInvites/{inviteId} {
      allow get: if (isActiveOwner() && sameSalon(resource.data)) || canReadPendingInvite();
      allow list: if isActiveOwner() && resource.data.salonId == memberSalon();
      // Invitation create, revoke, and reissue run on the trusted server.
      allow create, delete: if false;
      allow update: if canConsumePendingInvite();
    }
```

Independent rules checks confirmed that an owner cannot create, rewrite, revoke, or delete invitations from the client, and that clients cannot write `staffInviteAudit`. Independent API checks confirmed server create, revoke, and sequential reissue; cross-salon denial; and that a revoked invitation cannot be consumed. Owner UI create wrote `TL-986351E815534146B14E11567E389EB0` as pending stylist for salon A and recorded a `create` audit row. Owner UI revoke set that invitation to `revoked` and recorded a `revoke` audit row.

The remaining invitation-integrity gap is FA-04, introduced by the non-transactional reissue path.

## 6. Theoretical risks, not verified as exploitable

| Risk | Why it remains theoretical |
|---|---|
| Production appointment double-booking from query phantoms | Booking reads overlapping appointments inside a transaction, then inserts a new document. Firestore query locks cover documents returned by the query, not unseen concurrent inserts. The emulator produced one success in the independent overlapping-booking race. Production contention was not observed. A salon-stylist-date lock document would make the control explicit. |
| Gift-card redemption ignores `status` | Current issuance always writes `status: 'active'`, client writes are denied, and no application path voids a card. This is missing defense in depth until a void or expire state exists. |
| Production `trust proxy` spoofing | Local code still trusts one proxy hop. Whether Cloud Run overwrites `X-Forwarded-For` was not observed. Authenticated routes also consume a verified UID bucket. |
| Open public registration by salon ID | Permanent URLs use a non-secret salon identifier, as the third-audit remediation intended. Anyone who knows or guesses a salon ID can register as a verified customer of that salon. That is public onboarding, not privilege escalation. |
| Evening booking-date shift from `toISOString()` | `BookingFlow` builds `dateStr` with `d.toISOString().slice(0, 10)`. After 19:00 America/New_York, that UTC conversion can move a local calendar day forward. This pass ran in the afternoon and stored `2026-12-21` as selected. The evening path was not executed. |
| Orphaned Auth users | Customer and staff signup still attempt Auth cleanup after a failed profile write. That failure path was not forced in this pass. |
| Unicode identity collisions | Enrollment lowercases emails. NFKC normalization was not demonstrated as a collision. |
| Prompt injection against owner metrics | Owner metrics remain server-retrieved. A live model was not called. |
| Cache poisoning | Private avatars set `Cache-Control: private`. Production CDN behavior is **UNVERIFIED**. |
| HTTP request smuggling | Production framing was not observed. |

## 7. Functional verification

Functional checks used the isolated demo project `demo-truelengths-e2e`, Auth emulator `9099`, Firestore emulator `8080`, Storage emulator `9199`, and the audit app at `http://127.0.0.1:3010`. Seed password: `E2eTest!234`. No production Firebase project was targeted.

### Customer registration through permanent public salon URLs

**Held, with a post-verification UI stall.**

- `/?salon=salon-a` presented Salon A customer registration.
- Signup required email verification. Emulator verification succeeded.
- Enrollment wrote uid `GKSgWLFWkQfN25T4NsTeEjsFnD4q`, `fifth-customer@e2e.truelengths.test`, role `customer`, status `active`, salon `salon-a`.
- After verification, the UI returned to registration even though enrollment had succeeded. Sign-in then remained on “Verifying Role Permissions” until reload. After reload, the customer home loaded.
- `/?salon=salon-b` presented “Create your customer account for Salon B.”
- `GET /api/public/salons/salon-missing` returned `404`. The unknown-salon page still rendered a registration form with `salon-missing`. Independent API tests already confirmed that enrollment rejects unknown salons, unverified accounts, and privilege fields.

### Customer booking, cancellation, and account recovery

**Held for persistence and cancellation. Date display is wrong in US Eastern time.**

- Booking Salon A Silk Press with Stylist A for `2026-12-21` at `10:00 AM` created `apt-df0b2a72-638f-47ba-bb93-3681d1870419` with salon `salon-a`, price `80`, and status later canceled by the customer.
- A second booking for `11:00 AM` created `apt-586aab8a-32b3-4a0e-91dd-b8cd9f66ac42`.
- Customer cancel wrote `status: canceled`. The canceled tab showed the appointment.
- Confirmation stored the selected date `2026-12-21`. My Appointments rendered `DEC 20 SUN` because `new Date('2026-12-21')` is UTC midnight, which is the previous evening in America/New_York.
- The e2e seed stores `duration: 90` rather than `durationMinutes`. Confirmation showed a blank duration; the server defaulted the saved appointment to 60 minutes. Catalog management writes `durationMinutes`. This is a seed/data-shape mismatch plus a missing UI fallback.
- Forgot-password for the registered customer returned the generic message “If an account exists for this email, a password-reset message has been sent.” The Auth emulator issued a `PASSWORD_RESET` code. Completing that code changed the password; the old password then failed. The original password was restored after the check.
- Forgot-password for an unknown email returned the same generic message.

### Stylist appointment and customer management

**Held for status changes and formula save. Schedule labeling is wrong.**

- Stylist A signed in through Staff Portal and saw both Fifth Audit Customer appointments.
- Start moved the `11:00 AM` appointment to `in_progress`. Complete moved it to `completed`.
- A hair formula for Fifth Audit Customer / Salon A Silk Press saved to `formulas/f-1797788941116` with `salonId: salon-a`.
- Redeeming missing card `GC-MISSING-FIFTH` returned “Gift card not found in this salon.”
- “Today’s Client Schedule” listed both appointments even though they were stored for `2026-12-21` and the audit date was `2026-12-20`. The list filters by `stylistId` only.

### Owner dashboard, staff invitations, inventory, and account administration

**Held.**

- Owner dashboard showed 1 appointment, 2 clients, and `$80` completed revenue after the stylist completed the silk press.
- Staff manager displayed the permanent public URL `http://127.0.0.1:3010/?salon=salon-a`.
- Owner created and revoked a stylist invitation, with matching audit rows.
- Owner disabled Stylist A, then reactivated the account.
- Registered customer accounts are listed without a disable or reactivate control. Server disable/reactivate for customers was verified in Phase 1 API tests, not in this owner UI list.
- Inventory started empty. Adding “Fifth Audit Moisture Elixir” saved `inventory/inv-e9a8edcd-ca90-48c4-9bd2-81138945e022` with `salonId: salon-a` and stock `20`.
- Owner calendar placed both appointments on Monday, December 21, 2026. Sunday, December 20 showed 0 bookings.

### Mobile and desktop workflows

**Held for the exercised screens.**

- Desktop viewport `1280×800` rendered the owner dashboard with metric cards and operations actions.
- A narrow viewport rendered the owner dashboard as stacked cards and the Salon B registration form without horizontal overflow (`scrollWidth` matched `innerWidth`).
- Booking continue and stylist Start controls sat behind the fixed bottom navigation until the page was scrolled. The controls remained reachable after scroll.

### Graceful failure when external services are unavailable

**Held.**

- The audit server had no `GEMINI_API_KEY`. Customer assistant and owner advisor both returned “The AI assistant has not been connected yet. Please contact salon support. Your question is ready to resend below.” No provider internals were shown.
- `GET /api/gift-cards/availability` returned `purchaseEnabled: false` and “Gift card purchasing is disabled until a payment processor is integrated.”
- Independent API check `AI assistant reports a configured-unavailable provider without leaking internals` passed.

### Functional defects recorded in this pass

| ID | Defect | Release impact |
|---|---|---|
| FN-01 | Customer appointment dates render one local day early in America/New_York | Customers can be shown the wrong weekday for a correctly stored booking. |
| FN-02 | Stylist “Today’s Client Schedule” lists every appointment for that stylist | Staff can treat future or canceled work as today’s book. |
| FN-03 | After public signup verification, the UI can stall on role verification until reload | First-time customers may think enrollment failed. |
| FN-04 | Unknown public salon URLs still render the registration form | Server enrollment fails closed; the UI does not. |
| FN-05 | Owner customer list has no disable/reactivate control | Customer lockout is API-capable and UI-incomplete. |
| FN-06 | Booking confirmation duration is blank when a service lacks `durationMinutes` | Display only in this seed; saved duration used the 60-minute server default. |

## 8. Verification of previously reported findings

| Prior finding | Independent result on `ce0fb9e` |
|---|---|
| IA-01 avatar token protection | **Held.** Foreign avatar URLs did not attach a token. |
| IA-02 customer invitation email verification | **Held.** Unverified public registration was rejected. |
| IA-03 cross-salon appointment isolation | **Held.** Customer A could not book salon B. Owner A could not reassign to a foreign stylist. |
| IA-04 gift-card client writes and restoration | **Held.** Client writes remained denied. Owner increase-to-restore returned `409`. |
| IA-05 trusted hostname validation | **Held.** Avatar API URLs ignored forwarded host. |
| IA-06 default salon membership fallbacks | **Held.** Legacy accounts without membership could not read appointments, book, or use AI. |
| IA-07 stylist rewrite of another public card | **Held** in existing suites. |
| IA-08 unexpected customer booking fields | **Held** as a denied client create path. |
| IA-09 owner rewrite of booked price | **Held** in existing suites. |
| IA-10 owner gift-card field injection | **Held** as a denied client write path. |
| IA-12 IP-only rate limits | **Held for authenticated callers** in existing unit tests. Production forwarded-header handling remains **UNVERIFIED**. |
| IA-13 / SA-05 / TA-03 concurrent overspend and retry debit | **Held.** Keys are required. Concurrent, conflicting, and 31-second delayed keyed retries held. |
| IA-14 required reviews | **Still open.** Review count remains 0. |
| IA-15 emulator gift-card purchasing footgun | **Held.** Production checkout returned `503`. Runtime checks reject emulator gift-card pay in production configuration. |
| SA-01 unverified staff invitation consumption | **Held.** |
| SA-02 owner reassignment to a foreign stylist | **Held.** |
| SA-03 reusable booking links | **Held.** Current booking links remain single-use. Public registration is a separate permanent URL. |
| SA-04 / TA-04 legacy credentials without expiry | **Held.** Legacy and expired booking links failed closed. |
| SA-06 owner restoration of spent gift-card value | **Held.** |
| SA-07 workflow token permissions | **Held.** Workflows set `permissions: contents: read`. |
| SA-08 AI access with missing status | **Held.** |
| TA-01 concurrent enrollment membership overwrite | **Held.** Concurrent public enrollment created one membership. |
| TA-02 public multi-customer registration | **Held.** Two verified customers enrolled as `customer` only. |
| TA-05 / FA-03 owner staff-invite field allowlist | **Held for client writes.** Concurrent server reissue is open as FA-04. |
| FA-01 disabled profile writes | **Held.** |
| FA-02 cent-safe gift-card redemption | **Held.** |
| Disabled account and session enforcement | **Held.** |
| Private avatar access authorization | **Held** in independent and existing suites. Residual production download tokens are **UNVERIFIED**. |
| Production gift-card purchases remain disabled | **Held** in handler, availability, and UI availability checks. Production process environment was not inspected. |

## 9. Supporting evidence and local test results

Independent tests were added only in this worktree. They assert the secure outcome. Failures are findings. Application source was not modified.

```bash
node --import tsx --test tests/fifthIndependentAudit.unit.test.ts
npx firebase emulators:exec --config firebase.fifth-audit.json --only firestore --project demo-truelengths-fifth-audit-rules "node tests/fifthIndependentAudit.rules.mjs"
npx firebase emulators:exec --config firebase.fifth-audit.json --only auth,firestore --project demo-truelengths-fifth-audit-api "node --import tsx tests/fifthIndependentAudit.persistence.mjs"
```

Isolated independent-test ports: Firestore `28080`, Auth `29099`, Storage `29199`. UI checks used a separate default-port emulator set for `demo-truelengths-e2e`. Demo projects only.

| Suite | Result |
|---|---|
| Independent unit tests | 9 passed, 0 failed |
| Independent rules tests | 17 passed, 0 failed |
| Independent API tests with genuine Auth emulator ID tokens | 22 passed, 1 failed |
| Concurrent reissue race, 8 trials | 8/8 left 2 pending invitations |
| Existing `npm run test:security` | 52 passed, 0 failed |
| Existing `npm run test:rules` | 167 passed; first-audit rules 8 passed; second-audit rules 13 passed; fourth-audit rules 7 passed |
| `npm run test:storage` | 4 passed, 0 failed |
| `npm run test:auth` | 4 passed, 0 failed |
| `npm run test:pilot-api` | 16 passed, 0 failed |
| `npm run test:third-audit-api` | 10 passed, 0 failed |
| `npm run test:fourth-audit-api` | 6 passed, 0 failed |
| `npm run test:ai:rules` | 15 passed, 0 failed |
| `npx tsc --noEmit` | Passed |
| `npm run test:secrets` | Passed |
| `npm run audit:prod` | 0 vulnerabilities |
| `npm run build` | Passed. Existing warning: main JS chunk about 1,260 kB |
| Hosted `verify` and `security` on `ce0fb9e` | Both SUCCESS |

Independent API failure: concurrent staff-invitation reissue left two pending invitations.

Positive controls that passed: FA-01 profile-write denial; FA-02 whole-cent redemption and delayed retry; sequential FA-03 create/revoke/reissue; public registration; cross-salon booking isolation; overlapping-booking race; disabled-token revocation; production checkout `503`; AI unavailable without internal leakage.

### Existing tests: false confidence and missing negatives

Passing CI on `ce0fb9e` did **not** mean every requested property held.

| Existing passing check | What it missed |
|---|---|
| `npm run test:fourth-audit-api` | Sequential invitation create, revoke, and reissue. Concurrent reissue is untested. |
| Hosted `verify` and `security` SUCCESS | These jobs do not run the fifth-audit concurrent-reissue negative. |
| Fourth-audit rules suite | Confirms client invitation immutability. Does not exercise the server reissue race. |
| Customer appointment UI | Stores `YYYY-MM-DD` correctly and still displays the previous local day. |
| Stylist schedule UI | Shows appointments without asserting that they belong to today. |

## 10. Production readiness

`PRODUCTION_READINESS_CHECKLIST.md` was reviewed. Production access remained unused. No production IAM, Firestore, Auth, Storage, billing, backup, or customer records were read or modified.

### Verified locally on this commit

| Control | Local evidence |
|---|---|
| Application authorization | Firestore rules and server handlers fail closed for the independent negatives that passed. |
| Gift-card purchasing disabled | Availability endpoint and production checkout checks. |
| `salonId` fail-closed authorization | Legacy accounts without membership cannot read appointments, book, or use AI. Migration remains dry-run only. |
| Legacy enrollment expiry | Missing, invalid, expired, and revoked credentials fail closed in independent and existing tests. |
| Named-database rules target | Local emulator and `firebase.json` use `ai-studio-truelengthssalon-3564fd68-a6c4-46b9-a5f3-006f83dc8618`. |
| Hosted required checks | `verify` and `security` SUCCESS on `ce0fb9e`. |

### Outstanding operational requirements — UNVERIFIED

| Checklist item | Status this pass | Stop condition still open? |
|---|---|---|
| IAM least privilege | **UNVERIFIED.** Production IAM was not inspected. | Yes, until an authorized read-only review. |
| Backup restoration, PITR, delete protection | **UNVERIFIED.** No backup or restore test was run. | Yes. |
| Production `APP_URL` | **UNVERIFIED.** | Yes. |
| Residual private avatar download tokens | **UNVERIFIED.** Token revoke script was not executed. | Yes. |
| Appointment index `salonId` + `stylistId` + `date` | **Undeclared** in `firestore.indexes.json`. Emulator booking succeeded because indexes are created automatically. Production index readiness was not inspected. | Yes. OB-01. |
| Legacy enrollment credential inventory | **UNVERIFIED** in production. Local tests show fail-closed expiry. | Yes, until an authorized read-only inventory. |
| `salonId` migration | Dry-run only. No live migration. Production records were not scanned. | Yes. |
| Cloud Run forwarded-header / `trust proxy` behavior | **UNVERIFIED.** | Yes. |
| Firebase billing | `DEPLOYMENT.md` still says not to deploy while billing is unresolved. | Yes. |

These items require a later separately authorized read-only production review. This audit did not grant that authorization.

## 11. Operational blockers

These are not all confirmed exploitable vulnerabilities. They still block a responsible pilot or commercial deploy.

#### OB-01 — Appointment overlap query has no committed composite index

`POST /api/appointments` and owner reschedule query `appointments` by `salonId` + `stylistId` + `date`. `firestore.indexes.json` lists other appointment indexes and omits that composite. Production booking can fail closed until the index is deployed and verified.

#### OB-02 — Records missing `salonId` still fail closed pending a reviewed migration

Authorization does not default missing membership to `truelengths-main`. That protects tenants and can lock out unmigrated records.

#### OB-03 — Unused legacy production enrollment links have not been inventoried

The server rejects missing or invalid expiry. Production records were not read.

#### OB-04 — Production operations evidence is unverified

Backups, restore, point-in-time recovery, delete protection, IAM, production `APP_URL`, residual avatar download tokens, index readiness, and Cloud Run proxy headers were not inspected.

#### OB-05 — Gift-card purchasing has no production processor

Checkout remained disabled. Purchasing must stay disabled until a real processor exists.

#### OB-06 — Firebase billing and deploy notes remain unresolved

`DEPLOYMENT.md` still records unresolved billing and says not to deploy from the security worktree until billing is restored.

#### OB-07 — Concurrent staff-invitation reissue is not unique

FA-04 remains open.

#### OB-08 — Customer-facing appointment dates can display the wrong local day

FN-01 remains open.

## 12. Accepted residual risks requiring owner approval

These items are not recommended as silent acceptances. If a later decision proceeds despite them, the owner should approve each one explicitly.

| Residual risk | Why it remains | Suggested owner decision |
|---|---|---|
| IA-14 zero approving reviews on `main` | Protection currently requires checks, not reviews. | Do not accept for commercial deploy. Require at least one review. |
| IA-16 public catalog `get` by ID | Catalog isolation is list-scoped only. | Acceptable for a single-salon pilot if catalog data is intended to be public. Revisit before a second commercial salon. |
| IA-18 unauthenticated health endpoint | Discloses service name and version only. | Acceptable if no secrets are added later. |
| IA-19 missing browser security headers | Clickjacking and MIME protections are absent. | Accept only for a tightly controlled pilot; add headers before commercial deploy. |
| IA-20 `firebase-tools` moderate advisories | Production runtime audit is clean. | Accept for runtime; track for CI and developer machines. |
| Public registration by salon ID | Permanent URLs are intentionally non-secret. | Accept as public onboarding if salon IDs are treated as public. |
| Gift-card purchasing disabled | No production processor. | Must remain disabled. |
| Query-phantom double booking | Emulator races held; production contention unobserved. | Accept only with the overlap index deployed and a follow-up production watch. |
| FN-03 post-verification reload | Enrollment persisted; UI recovery required reload. | Do not accept for a customer-facing pilot without a fix or a documented support workaround. |

FA-04 is a confirmed vulnerability, not a residual risk recommended for acceptance.

## 13. Recommended remediation

1. Make staff-invitation reissue transactional and unique per salon and email.
2. Parse and display appointment `YYYY-MM-DD` values as local calendar dates. Filter the stylist schedule to the intended day, or rename the heading.
3. Add and deploy the appointment `salonId` + `stylistId` + `date` composite index before relying on production booking.
4. Require pull-request reviews on `main` and add the fifth-audit concurrent-reissue negative to CI.
5. Complete a reviewed `salonId` migration and an authorized read-only inventory of unused legacy enrollment links before any second commercial salon.
6. Verify backups, PITR, delete protection, IAM, `APP_URL`, residual avatar tokens, and Cloud Run proxy headers on staging.
7. Keep gift-card purchasing disabled until a real payment processor exists.
8. Repair post-verification session entry, unknown-salon registration UI, and customer disable controls before a customer-facing pilot.

## 14. Remaining production blockers

1. FA-04 concurrent staff-invitation reissue can mint two live pending invitations
2. FN-01 customer appointment dates display the wrong local day
3. Gift-card purchasing must remain disabled until a real processor exists
4. Reviewed migration of records that still lack `salonId`
5. Production appointment overlap index is undeclared (OB-01)
6. Production backups, PITR, delete protection, IAM, `APP_URL`, residual avatar tokens, and index readiness are **UNVERIFIED**
7. Required pull-request reviews are still not enabled on `main`
8. Firebase billing remains unresolved in `DEPLOYMENT.md`

## 15. Untested areas and limitations

- No production traffic, production Firestore, production Auth, production Storage, or production IAM was accessed.
- No real customer information was read.
- No live payment processor exists to test.
- Cloud Run header handling for `X-Forwarded-*` was not observed.
- Password-reset mailbox delivery was exercised only against the Auth emulator.
- Backup restore, PITR, delete protection, 100-salon load, and live AI provider billing were not tested.
- Direct Auth signup that leaves an orphaned user was not forced.
- Production appointment overlap under real Firestore contention was not observed.
- Evening `toISOString()` booking-date conversion was reviewed in code and not executed after 19:00 local time.
- Emulator success is not production evidence.
- Other worktrees contain work that was not part of this commit.
- This assessment did not merge PR #23, deploy, or change branch protection.
- The dirty development worktree was not used as the audit target.
- Independent tests remain untracked in the audit worktree and were not added to the PR.

## 16. GO / NO-GO decisions

### Application security: **NO-GO**

FA-01, FA-02, and the originally reported FA-03 client-write issue held. Previous critical and high remediations also held in this independent pass. Application security is still NO-GO because FA-04 is a confirmed Medium invitation-integrity defect in the new server reissue path, IA-14 remains open, and browser security headers are still absent. Passing existing suites and hosted CI is not a security certification.

A later application-security GO can be reconsidered only after FA-04 is fixed, the concurrent-reissue negative is added to CI, and the independent suite is re-run on the new commit.

### Controlled single-salon pilot: **NO-GO**

A single-salon pilot cannot treat staff-invitation reissue as unique, cannot treat customer appointment dates as correctly displayed, and does not yet have verified production indexes, backups, IAM, `APP_URL`, residual avatar-token cleanup, or a reviewed membership migration. Gift-card purchasing must remain disabled. FN-03 can strand a newly verified customer until reload.

A later pilot can be reconsidered only after FA-04 and FN-01 are fixed, the appointment overlap index is deployed, gift-card purchasing remains disabled, unused legacy enrollment links are inventoried, remaining `salonId` gaps are reviewed, post-verification sign-in is reliable, and staging verification of backups, restore, IAM, `APP_URL`, and avatar objects is complete.

### Commercial multi-salon deployment: **NO-GO**

Multi-salon use additionally requires the reviewed `salonId` migration, required code review, production load evidence, catalog-isolation decisions, and the unverified production controls above. Concurrent enrollment and cross-salon confidential reads held in this local pass. Those results do not replace production migration, index, and operations evidence. One hundred salons would also need per-tenant operational monitoring that this assessment did not obtain.

Remediate the blockers, add the independent negative tests to CI, re-run this suite, and complete a staging review before any pilot. Even after those fixes, this application should not be described as completely secure.
