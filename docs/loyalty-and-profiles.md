# Profile and loyalty protections

Customer and staff self-edits can change only `name`, `phone`, `avatar`, `hairType`, `notes` and a server timestamp in `updatedAt`. Rules validate types and lengths. Email remains tied to sign-in identity and is read-only in the profile form. Changes to points, tier, lifetime earnings, role, status, salon, UID, document ID, account dates, invite metadata and unknown fields are denied, including field deletion, transforms and full-document replacement. Owner management of account roles/status is retained within explicit matching salon membership; client changes to UID, email, document ID and salon membership are blocked. Staff profile directory queries are scoped to the verified profile salon. Missing legacy membership is not silently assigned; even owner clients cannot write loyalty balances or tiers directly.

Customer signup is restricted to the authenticated UID/email, active customer role, the original salon, and zero points/Gold tier. Extra privilege or lifetime-balance fields are rejected. Pending stylist signup still requires an atomically consumed, matching owner-issued invite. Signup does not award bonus points.

## Trusted earning

`POST /api/loyalty/appointments/:appointmentId/status` verifies a Firebase ID token with revocation checks and rereads the actor inside a Firestore transaction. An active owner of the appointment salon or its assigned active stylist can start/complete the service. Clients cannot directly change appointment status or award markers. Stylists cannot reassign appointments or change their customer/price through direct writes.

Completion validates the server-side service catalog, salon ownership and booked price. Price discrepancies, missing catalog entries, canceled appointments and previously completed appointments without a trusted receipt are rejected for review; old completions are not credited retroactively. The current catalog price must match the booking price, so catalog price changes may require owner review before completion.

Active linked customers earn one point per full dollar of catalog service price. Status, balance, lifetime earnings, tier and an immutable award receipt commit together. A deterministic appointment receipt prevents duplicate awards on retries, concurrent completion or attempts to reopen a completed service. Guest/inactive-customer appointments can complete with zero points and never create a customer account. Staff completion is the earning trigger; payment reconciliation and product-purchase earning are not implemented.

Lifetime earned points promote Gold to Platinum at 500 and Diamond at 1,000. Redemptions do not demote earned tiers. Existing balances/tiers are preserved; missing lifetime earnings initialize from the existing balance and the minimum implied by an existing tier. No production balance migration or automatic cleanup of historical credits is performed.

## Trusted redemption

`POST /api/loyalty/redeem` accepts only a reward ID and UUID retry ID as operation inputs. Identity and salon come from the authenticated customer's current active profile. Catalog cost/title and availability come from Firestore. Actor, appointment, service, reward and linked customer records must have explicit matching salon membership; missing membership fails closed and requires a separately reviewed migration. Reward catalog writes are also restricted to the owning salon. Client-supplied balances, costs, targets and salon IDs cannot choose the debit. Invalid/nonpositive/fractional costs, foreign rewards and insufficient/invalid balances are rejected.

One transaction debits the latest balance, retains lifetime earnings/tier, records a reward snapshot/audit receipt, and creates a private customer inbox notification. Concurrent requests cannot overspend. A receipt scoped to UID plus retry ID prevents duplicate debits; reusing it for another reward is rejected. The browser retains pending IDs across retries/reloads where local storage is available and reports success only after a valid server receipt. Templates or copied page state cannot change server balances.

`loyaltyTransactions` permits scoped customer/owner reads and denies all client writes/deletes. Trusted server code uses the Admin SDK. A 15-second deadline returns an unconfirmed-operation error on timeout; an already-started database commit may still finish, so clients must retry with the same ID. Provider/storage errors never trigger an optimistic local balance change.

## Verification and release

Run `npm run lint`, `npm run test:loyalty`, `npm run build`, and `npm run test:rules`. The emulator suite covers direct profile tampering and signup inflation, allowed personal edits, forged completed bookings, authorization/salon checks, completion idempotency, concurrent awards/debits, catalog validation, protected receipts and failure behavior. Tests use only emulator balances.

Deploy the application and the matching named-database Firestore rules together. Old client versions that directly change points or status will be rejected by the hardened rules. Private `.local-backups` are excluded from both Cloud source uploads and Docker build context.
