# Legacy enrollment-link inventory and remediation plan

This plan covers booking links, customer invitations, and any other `salonEnrollmentLinks` documents that lack a valid `expiresAt`. It does **not** authorize production writes.

## Current code control

After the third-audit remediation, the application rejects enrollment credentials whose `expiresAt` is missing, invalid, or already elapsed. Unused legacy booking links therefore fail closed without changing stored records.

## Read-only inventory

Use `npm run inventory:legacy-enrollment-links` against a loopback Firestore emulator.

A production inventory requires a separate authorization. If that authorization is later granted, run the same script with `--read-only-production`. The script:

- reads `salonEnrollmentLinks`
- reports active links with missing or invalid expiry
- never writes, revokes, or backfills

Do not run the production inventory from this remediation pass.

## Reviewed remediation options

After an authorized read-only production inventory, an owner can choose one of these reviewed actions. None of them should be executed until that review:

1. **Leave fail-closed.** Unused legacy links remain stored but unusable because the server rejects missing or invalid expiry. This is the default after deploy.
2. **Revoke unused legacy links.** An owner revokes each unused legacy credential through the existing owner revoke API after confirming the link ID and salon.
3. **Reissue.** Create a new expiring booking link or a new public salon URL (`/?salon=<salonId>`) and stop publishing the legacy URL.

Do not silently backfill `expiresAt` on production records. A backfill would extend the life of a credential that currently fails closed.

## Out of scope for this pass

- Production reads or writes
- Automatic revocation
- Merge or deploy
