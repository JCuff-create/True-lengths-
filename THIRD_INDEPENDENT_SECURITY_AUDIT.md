# Third independent security audit — True Lengths

This is an independent third-round assessment of pull request 23 after the second-audit remediations. It does **not** declare the application secure.

| Item | Value |
|---|---|
| Assessment date | 2026-12-20 |
| Target | PR [#23](https://github.com/JCuff-create/True-lengths-/pull/23), `security/commercial-audit-20261219` |
| Commit audited | `cfbef20b4717bc7defdab2fdfe177e3736dc6393` (`Record hosted verify and security success on the pilot acceptance checklist.`) |
| Isolated worktree | `/Users/javencuff/Developer/true-lengths-third-independent-audit-20261220` |
| Worktree state | Detached HEAD at the target commit |
| Frameworks | OWASP ASVS, OWASP Top 10, OWASP API Security Top 10 |
| Application source | Unchanged |
| Production writes, merge, deploy | None |

Other checkouts were left in place, including the dirty development worktree at `/Users/javencuff/Developer/True-lengths-` on `chore/overnight-hardening-20261215`, the first-audit worktree, the second-audit worktree, and `/Users/javencuff/Developer/true-lengths-security-audit`. No production resources, customer data, billing, Auth accounts, or GitHub protection settings were modified. PR #23 was not merged.

Hosted `verify` and `security` checks on this commit were `SUCCESS`. Those results were treated as incomplete evidence.

## 1. Exact commit audited

The open PR 23 head at assessment time was `cfbef20b4717bc7defdab2fdfe177e3736dc6393`. The first independent audit examined `46b4137`. The second independent audit examined `41bc68b`. This third audit re-examined the later remediations independently and did not treat passing existing tests as proof that a fix is effective.

## 2. Executive summary

Several second-audit remediations held under independent negative tests on this commit:

- Customer invitations without `expiresAt` fail closed.
- Staff invitations require a verified email and an unexpired timestamp.
- Booking-link enrollment requires a verified email.
- Immediate gift-card retries, keyed retries, and concurrent keyed redemptions did not debit twice.
- Concurrent overspend remained blocked.
- Owner gift-card restoration remained denied.
- Client appointment creates, price rewrites, and foreign-stylist reassignment remained denied.
- Cross-salon appointment, formula, gift-card, commission, avatar, disable, booking, and AI checks failed closed.
- Disabled-account session reuse returned 401 after token revocation.
- Production gift-card checkout remained fail-closed.

Those remediations are necessary and not sufficient. Independent tests that assert the secure outcome still failed for:

1. Concurrent customer enrollment overwriting salon membership.
2. Delayed gift-card redemption retries debiting twice.
3. Legacy booking links without expiration dates remaining usable.
4. Public website registration being unable to enroll a second legitimate customer.

Existing suites continued to pass while those negatives failed. Several existing tests encode sequential enrollment, immediate gift-card retry, and single-use booking links. They do not cover the race, delayed retry, legacy booking-link, or multi-customer public-registration cases required in this round.

Live backups, point-in-time recovery, delete protection, IAM, production `APP_URL`, residual avatar download tokens, and Cloud Run header handling were not inspected and are **UNVERIFIED**.

**Controlled single-salon pilot: NO-GO.**  
**Commercial multi-salon deployment: NO-GO.**

## 3. Requested verification results

| Requested check | Result |
|---|---|
| Concurrent customer enrollment cannot overwrite an existing user's salon membership | **Failed.** In 20/20 emulator races, one verified account with no profile submitted two salon links at once. Both requests returned `200` with `preserved: false` and different `salonId` values. The stored profile kept only the last write. |
| Gift-card redemption remains idempotent during retries, concurrent requests, and delayed retries | **Partially held.** Immediate retries, keyed retries, delayed keyed retries, concurrent keyed retries, and concurrent overspend held. A delayed retry after 31 seconds without an idempotency key debited twice (`100 → 88 → 76`). |
| Legacy enrollment credentials without expiration dates are handled securely | **Partially held.** Legacy customer invitations and staff invitations without `expiresAt` failed closed. Legacy booking links without `expiresAt` remained readable and usable. |
| Public website registration supports multiple legitimate customers without reusing privileged enrollment credentials | **Failed.** Customer signup still requires a booking link or invitation. A current booking link enrolled the first verified customer and rejected the second with `404`. There is no public salon registration path that is separate from those privileged credentials. |
| Previous critical, high, and medium findings remain remediated | **Mostly held, with residuals.** IA-01 through IA-06 and SA-01, SA-02, SA-06, IA-07, and IA-09 held in this pass. SA-03 was closed as reusable unverified booking links, but that change broke multi-customer public registration. SA-04 held for customer and staff invites and failed for legacy booking links. SA-05 held for immediate retry and failed for delayed retry. IA-14 remains open. |
| Cross-salon authorization, disabled accounts, avatar security, appointment isolation, and AI access controls remain enforced | **Held** in the independent emulator run with genuine Auth tokens. |
| Production gift-card purchases remain disabled | **Held** in handler, runtime-config, and availability tests. Production process environment was not inspected. |

## 4. Confirmed vulnerabilities by severity

Findings below were reproduced locally with synthetic data. Theoretical risks are listed separately.

### High

#### TA-01 — Concurrent customer enrollment can overwrite salon membership

**Severity:** High  
**OWASP:** A01 Broken Access Control, A04 Insecure Design, API1 Broken Object Level Authorization  
**Status:** Confirmed on Auth and Firestore emulators with genuine ID tokens  
**Pilot impact:** High. A first-time signup that retries or opens two enrollment links can consume both credentials and keep only the last membership write.  
**Multi-salon impact:** High. The same race can place the account in salon A or salon B after both enrollments report success.

```148:152:src/server/enrollment.ts
    const existing = await options.db.doc(`users/${decoded.uid}`).get();
    if (existing.exists) {
      const profile = existing.data() || {};
      return res.json({ ok: true, preserved: true, salonId: profile.salonId, role: profile.role, status: profile.status });
    }
```

```169:205:src/server/enrollment.ts
      const salonId = await options.db.runTransaction(async (transaction) => {
        const linkSnap = await transaction.get(linkRef);
        ...
        transaction.set(options.db.doc(`users/${decoded.uid}`), {
          ...
          salonId: link.salonId,
          ...
          enrollmentCode: linkId,
        });
        transaction.update(linkRef, { status: 'used', usedByUid: decoded.uid, updatedAt: FieldValue.serverTimestamp() });
        return link.salonId as string;
      });
```

The existence check runs outside the transaction. The transaction reads only the enrollment link, then `set`s the user document. Two concurrent first-time enrollments for different salons do not contend on the same link document, so both can commit.

**Evidence**

Independent API check `concurrent customer enrollment cannot overwrite salon membership` failed on the first race:

```text
one:  { ok: true, preserved: false, salonId: "salon-a" }
two:  { ok: true, preserved: false, salonId: "salon-b" }
profile.salonId: "salon-a"
```

A follow-up reproduction ran 20 fresh verified accounts. `dualSuccess=20` and `overwritten=20`. Final membership was last-write-wins: 6 accounts ended in `salon-a`, 14 in `salon-b`. Sequential enrollment of an already enrolled salon A customer against a salon B link still preserved `salon-a`. Existing tests cover that sequential path only (`existing customer accounts keep their salon membership`).

**Remediation:** Read `users/{uid}` inside the enrollment transaction. Create the profile only when it does not exist. If it exists, return the stored membership and do not consume a second salon credential. Never `set` over an existing membership document.

#### TA-02 — Public website registration cannot enroll a second legitimate customer

**Severity:** High  
**OWASP:** A04 Insecure Design, API6 Unrestricted Access to Sensitive Business Flows  
**Status:** Confirmed on Auth and Firestore emulators with genuine ID tokens  
**Pilot impact:** High. A salon website link can create one customer account, then stops working.  
**Multi-salon impact:** High. Public onboarding still depends on a privileged enrollment credential, and that credential is single-use.

Customer signup still requires `enrollmentCode` (`src/context/AuthContext.tsx` lines 304–305). The public page reads `salonLink` from the query string (`src/components/auth/WelcomeAuthView.tsx` lines 55–60). New booking links expire after 7 days and are marked `used` after the first successful enrollment (`src/server/enrollment.ts` lines 65–75 and 204). The owner UI states that a booking link “expires in 7 days and can be used once.”

The second-audit remediation closed reusable booking-link credentials by making those links single-use. That change also removed the only public path that could enroll more than one website customer.

**Evidence**

- First verified customer using `BK-PUBLIC01`: `200`, membership `salon-a`.
- Second verified customer using the same public link: `404` `This salon booking link is invalid or unavailable.`
- Existing suite `booking links cannot be reused by a second verified account` passed, which confirms the single-use behavior and does not test multi-customer public registration.
- Privileged customer invitations remained email-bound and single-use.

**Remediation:** Keep staff invitations and named customer invitations privileged, expiring, and single-use. Add a separate public salon registration path keyed by a non-secret salon identifier, verified email, rate limits, and server-assigned membership. Do not reuse a one-time invitation secret as the public website signup credential.

### Medium

#### TA-03 — Delayed gift-card redemption retries debit twice

**Severity:** Medium  
**OWASP:** A04, API6  
**Status:** Confirmed with genuine Auth emulator ID tokens  
**Impact:** A network retry more than 30 seconds after a successful redemption charges the card again. Immediate retries and keyed retries held.

```10:10:src/server/giftCards.ts
const RETRY_WINDOW_MS = 30_000;
```

```274:279:src/server/giftCards.ts
    const idempotencyKey = String(req.body?.idempotencyKey || req.header('idempotency-key') || '').trim();
    ...
    if (idempotencyKey && !IDEMPOTENCY.test(idempotencyKey)) {
      return res.status(400).json({ error: 'A valid redemption idempotency key is required when one is supplied.' });
    }
```

```312:319:src/server/giftCards.ts
        if (!idempotencyKey && last && last.actorUid === uid && Number(last.amount) === amount && Date.now() - lastAt <= RETRY_WINDOW_MS) {
          return {
            redemptionId: last.redemptionId,
            ...
            replayed: true,
          };
        }
```

Idempotency keys are optional. No application client in `src/` calls `/api/gift-cards/redeem` or sends an idempotency key. The fallback is a 30-second same-actor, same-amount heuristic.

**Evidence**

| Case | Result |
|---|---|
| Immediate retry without a key, `$15` from `100` | Balance `85`. Held. |
| Retry with idempotency key `redeem-key-01` | `replayed: true`, balance `80`. Held. |
| Concurrent identical requests with the same key | Balance `90`. Held. |
| Concurrent `$60` redemptions against `$100` | One `200`, one `409`, balance `40`. Held. |
| Delayed retry after 31 seconds without a key, `$12` | First balance `88`; delayed response `replayed: false`; final balance `76`. **Failed.** |
| Delayed retry after 31 seconds with the original key | `replayed: true`, balance `82`. Held. |
| Concurrent same-actor `$10` requests without a key | One debit, second `replayed: true`, balance `90` in the reproduction run. |

Existing suite `retried gift card redemption without an idempotency key must not debit twice` passed because it retries immediately.

**Remediation:** Require an idempotency key on every redemption. Persist the key with the ledger row and replay the original result for the lifetime of that key. Do not treat a 30-second amount match as a substitute for idempotency. Make the staff client send and retain the key across retries.

#### TA-04 — Legacy booking links without `expiresAt` remain usable

**Severity:** Medium  
**OWASP:** A07 Identification and Authentication Failures, API2 Broken Authentication  
**Status:** Confirmed by unit test and Auth-emulator API test  
**Pilot impact:** Medium. A booking URL issued before expiry was added remains a standing enrollment credential until used or revoked.  
**Multi-salon impact:** Medium to High if those URLs were published.

```30:35:src/server/enrollment.ts
function invitationExpired(link: { expiresAt?: unknown; type?: unknown }) {
  const expires = expiresAtMs(link.expiresAt);
  // Customer invitations without an expiry are legacy credentials and fail closed.
  // Booking links issued before this change may lack expiresAt; new links always receive one.
  if (expires == null) return link.type !== 'booking';
  return !Number.isFinite(expires) || expires <= Date.now();
}
```

**Evidence**

- Unit: `GET` of `BK-LEGACY01` returned `200`. The secure assertion expected `404`.
- API: unauthenticated read of `BK-LEGACY01` returned `200`.
- Legacy customer invitation `CI-LEGACY01` without `expiresAt` returned `403` and created no profile.
- Legacy staff invitation `TL-LEGACYINVITE` without `expiresAt` could not be read or consumed.

Existing suite `legacy invitations without expiresAt must not remain usable` covers customer invitations only.

**Remediation:** Treat a missing `expiresAt` as expired for booking links as well as invitations. Revoke or backfill every unused legacy booking link before relying on the new TTL.

#### IA-14 — `main` still requires zero approving reviews

**Severity:** Medium  
**OWASP:** A08 Software and Data Integrity Failures  
**Status:** Confirmed by GitHub API read on 2026-12-20

`GET /repos/JCuff-create/True-lengths-/branches/main/protection` returned required checks `verify` and `security`, `enforce_admins: true`, force pushes disabled, and `required_approving_review_count: 0`.

`GITHUB_BRANCH_PROTECTION.md` in this commit still says `main` is unprotected. That statement is stale. Protection was inspected only; it was not changed.

**Remediation:** Require at least one approving review, dismiss stale reviews, and keep `verify` and `security` required. Update the stale docs.

### Low

#### IA-16 — Public catalog documents remain readable by ID across salons

**Severity:** Low  
**Status:** Confirmed by rules review. Existing tests still encode public `get` as intended.

`services`, `publicStylists`, `gallery`, `loyaltyRewards`, and `salons` allow `get: if true`. List operations are salon-scoped. Exposed fields are catalog or public-card data. Commission reads of confidential `stylists` records remained staff-only and salon-scoped in this pass.

#### IA-18 — Health endpoint is unauthenticated

**Severity:** Low  
**Status:** Confirmed by code review

`server.ts` lines 328–330 return service identity and version. This discloses no secrets.

#### IA-19 — Application security headers are still absent

**Severity:** Low  
**Status:** Confirmed by code review

`server.ts` does not set Content-Security-Policy, `X-Frame-Options` / `frame-ancestors`, `Referrer-Policy`, or HSTS.

#### IA-20 — Development dependency advisories under `firebase-tools`

**Severity:** Low for production runtime; Medium for CI and developer machines  
**Status:** Confirmed by `npm audit` on this commit

- `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities
- Full `npm audit`: 7 moderate findings under `firebase-tools` (`glob` / `minimatch` / `archiver`)
- `npm audit fix --force` would downgrade `firebase-tools` and was not run

#### TA-05 — Owner staff-invite updates have no field allowlist

**Severity:** Low  
**Status:** Confirmed by code review; not separately emulator-tested in this pass

```488:490:firestore.rules
      allow update: if (isActiveOwner() && sameSalon(resource.data)
          && recordSalon(request.resource.data) == memberSalon())
        || canConsumePendingInvite();
```

Invitee consume is tightly constrained. A same-salon owner update is not limited to revoke fields.

**Remediation:** Allow owner updates to change only revocation or expiry fields.

### Theoretical risks, not verified as exploitable

| Risk | Why it remains theoretical |
|---|---|
| Production `trust proxy` spoofing | Local code still trusts one proxy hop (`server.ts` line 38). Whether Cloud Run overwrites `X-Forwarded-For` was not observed. Authenticated routes now also consume a verified UID bucket. |
| Orphaned Auth users | Customer and staff signup still attempt Auth cleanup after a failed profile write. That failure path was not forced in this pass. |
| Unicode identity collisions | Enrollment lowercases emails. NFKC normalization was not demonstrated as a collision. |
| Prompt injection against owner metrics | Owner metrics remain server-retrieved. A live model was not called. |
| Cache poisoning | Private avatars set `Cache-Control: private`. Production CDN behavior is **UNVERIFIED**. |
| HTTP request smuggling | Production framing was not observed. |

## 5. Verification of previously reported findings

| Prior finding | Independent result on `cfbef20` |
|---|---|
| IA-01 avatar token protection | **Held.** Foreign, protocol-relative, and path-traversal avatar URLs did not produce an authenticated request. |
| IA-02 customer invitation email verification | **Held.** Missing, unverified, and mismatched emails were rejected. |
| IA-03 cross-salon appointment isolation | **Held for create, read, and owner reassignment.** Customer A could not book salon B. Owner A could not reassign a salon A booking to the salon B stylist. |
| IA-04 gift-card client writes and restoration | **Held.** Client writes remained denied. Owner increase-to-restore returned `409`. |
| IA-05 trusted hostname validation | **Held.** `privateAvatarApiUrl` ignored forwarded host, forwarded proto, and request host. |
| IA-06 default salon membership fallbacks | **Held.** Rules require explicit `salonId`. Legacy accounts without membership could not read appointments, book, or use AI. |
| IA-07 stylist rewrite of another public card | **Held.** |
| IA-08 unexpected customer booking fields | **Held** as a denied client create path. |
| IA-09 owner rewrite of booked price | **Held.** Client price updates were denied. Server booking stored catalog price `80`. |
| IA-10 owner gift-card field injection | **Held** as a denied client write path. |
| IA-11 / SA-03 reusable booking links | **Closed as reusable credentials.** Booking links are single-use, expiring, and verified-email gated. TA-02 records the resulting public-registration failure. TA-04 records legacy booking links without expiry. |
| IA-12 IP-only rate limits | **Held for authenticated callers** in existing unit tests. Production forwarded-header handling remains **UNVERIFIED**. |
| IA-13 / SA-05 concurrent overspend and retry debit | **Concurrent overspend held. Immediate retry held. Delayed retry without a key failed (TA-03).** |
| IA-14 required reviews | **Still open.** Review count remains 0. |
| IA-15 emulator gift-card purchasing footgun | **Held in local runtime checks.** Production refuses emulator variables. Checkout requires `NODE_ENV !== 'production'`, loopback Firestore, and `ALLOW_EMULATOR_GIFT_CARD_PAY=1`. Production process environment was not inspected. |
| SA-01 unverified staff invitation consumption | **Held.** |
| SA-02 owner reassignment to a foreign stylist | **Held.** |
| SA-04 legacy invitations without expiry | **Held for customer and staff invitations. Failed for legacy booking links (TA-04).** |
| SA-06 owner restoration of spent gift-card value | **Held.** Increases returned `409`. |
| SA-07 workflow token permissions | **Held.** `ci.yml` and `security.yml` set `permissions: contents: read`. |
| SA-08 AI access with missing status | **Held.** Missing status, disabled, and missing-salon profiles were rejected. |
| Disabled account and session enforcement | **Held locally.** Disable revoked a real Auth emulator token (`401` on reuse). Production Auth was not tested. |
| Private avatar access authorization | **Held.** Unauthenticated reads failed. Salon B could not read salon A's private avatar. Disabled accounts were denied. Self-read succeeded. Storage rules still deny client read/write of private objects. Residual production download tokens are **UNVERIFIED**. |

## 6. Supporting evidence and local test results

Independent tests were added only in this worktree. They assert the secure outcome. Failures are findings.

```bash
node --import tsx --test tests/thirdIndependentAudit.unit.test.ts
npx firebase emulators:exec --only firestore --project demo-truelengths-third-audit-rules "node tests/thirdIndependentAudit.rules.mjs"
npx firebase emulators:exec --only auth,firestore --project demo-truelengths-third-audit-api "node --import tsx tests/thirdIndependentAudit.persistence.mjs"
npx firebase emulators:exec --only auth,firestore --project demo-truelengths-third-audit-repro "node --import tsx tests/thirdIndependentAudit.repro.mjs"
```

| Suite | Result |
|---|---|
| Independent unit tests | 5 passed, 1 failed |
| Independent rules tests | 12 passed, 0 failed |
| Independent API tests with genuine Auth emulator ID tokens | 18 passed, 4 failed |
| Independent race reproduction | 20/20 concurrent enrollments dual-succeeded and overwrote membership |
| Existing `npm run test:security` | 42 passed, 0 failed |
| Existing independent remediation unit tests | 24 passed, 0 failed |
| `npm run test:rules` | 167 passed; first-audit rules 8 passed; second-audit rules 13 passed |
| `npm run test:storage` | 4 passed, 0 failed |
| `npm run test:auth` | 4 passed, 0 failed |
| `npm run test:pilot-api` | 16 passed, 0 failed |
| `npm run test:ai:rules` | 15 passed, 0 failed |
| `npx tsc --noEmit` | Passed |
| `npm run test:secrets` | Passed |
| `npm run audit:prod` | 0 vulnerabilities |

Independent unit failure: legacy booking link without `expiresAt` remained readable.

Independent API failures:

- legacy booking link without `expiresAt` remained readable
- second public website customer could not enroll
- concurrent enrollment overwrote salon membership
- delayed gift-card retry without a key debited twice

Positive controls that passed: three-salon confidential reads failed closed; disabled, pending, and legacy accounts could not read appointments; client appointment creates and gift-card writes failed; customer A could not book salon B; owner A could not disable salon B; disable revoked a real session; salon B could not read salon A's private avatar; production checkout returned 503.

Independent emulator identities used Auth `accounts:signInWithPassword` and `verifyIdToken(..., true)`. Fixture bearer strings were not used as API credentials.

### Existing tests: false confidence and missing negatives

Passing CI on `cfbef20` did **not** mean the requested properties held.

| Existing passing check | What it missed |
|---|---|
| `existing customer accounts keep their salon membership` | Sequential preserve only. No concurrent first-time enrollment race. |
| `retried gift card redemption without an idempotency key must not debit twice` | Immediate retry only. No delayed retry after 30 seconds. |
| `legacy invitations without expiresAt must not remain usable` | Customer invitations only. Legacy booking links still work. |
| `booking links cannot be reused by a second verified account` | Confirms single-use links. Does not test multi-customer public registration. |
| Hosted `verify` and `security` SUCCESS | These jobs do not run the third-audit negatives. |

## 7. Recommended remediation

1. Make customer enrollment transactional on `users/{uid}` and refuse to overwrite an existing membership.
2. Split public salon registration from privileged invitations. Public registration must support many legitimate customers without a reusable secret.
3. Require durable gift-card redemption idempotency keys and replay the original ledger result after any delay.
4. Treat missing `expiresAt` as expired for booking links, and revoke unused legacy booking links.
5. Require pull-request reviews on `main` and add the third-audit negative tests to CI.
6. Complete a reviewed `salonId` migration before any second commercial salon, and verify backups, PITR, delete protection, IAM, `APP_URL`, residual avatar tokens, and Cloud Run proxy headers on staging.
7. Keep gift-card purchasing disabled until a real payment processor exists.

## 8. Remaining production blockers

1. TA-01 concurrent enrollment can overwrite salon membership
2. TA-02 public website registration cannot enroll a second legitimate customer
3. TA-03 delayed gift-card retry can debit twice
4. TA-04 legacy booking links without expiry remain usable
5. Gift-card purchasing must remain disabled until a real processor exists
6. Reviewed migration of records that still lack `salonId`
7. Production backups, PITR, delete protection, IAM, `APP_URL`, residual avatar tokens, and index readiness are **UNVERIFIED**
8. Required pull-request reviews are still not enabled on `main`

## 9. Untested areas and limitations

- No production traffic, production Firestore, production Auth, production Storage, or production IAM was accessed.
- No real customer information was read.
- No live payment processor exists to test.
- Cloud Run header handling for `X-Forwarded-*` was not observed.
- Browser end-to-end signup was not required; emulator API evidence was sufficient for the enrollment findings.
- Password-reset mailbox delivery and Firebase Auth email-enumeration settings were not tested against production.
- Backup restore, PITR, delete protection, 100-salon load, and live AI provider billing were not tested.
- Direct Auth signup that leaves an orphaned user was not forced.
- Owner staff-invite field allowlisting was reviewed in rules and not separately emulator-tested.
- Emulator success is not production evidence.
- Other worktrees contain work that was not part of this commit.
- This assessment did not merge PR #23, deploy, or change branch protection.

## 10. GO / NO-GO recommendations

### Controlled single-salon pilot: **NO-GO**

A single-salon pilot still cannot safely onboard website customers, cannot guarantee that a first-time enrollment race leaves a single consumed credential and a stable membership, and can double-debit a gift card when a staff redemption is retried after 30 seconds. Legacy booking links without expiry remain usable. Passing existing suites and hosted CI is not a release criterion.

A later pilot can be reconsidered only after TA-01, TA-02, TA-03, and TA-04 are fixed, gift-card purchasing remains disabled, unused legacy booking links are expired or revoked, and staging verification of backups, restore, IAM, `APP_URL`, and avatar objects is complete.

### Commercial multi-salon deployment: **NO-GO**

Multi-salon use additionally requires TA-01 to be closed, because concurrent enrollment can assign the same new account to different salons while both requests report success. The reviewed `salonId` migration, required code review, public registration that does not reuse privileged credentials, and the unverified production controls above also remain outstanding. One hundred salons would also need load evidence that this assessment did not obtain.

Remediate the blockers, add the independent negative tests to CI, re-run this suite, and complete a staging review before any pilot. Even after those fixes, this application should not be described as completely secure.
