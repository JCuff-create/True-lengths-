# Read-only production readiness checklist

This checklist is for a later authorized review. Completing it does **not** authorize merge, deploy, production writes, index deploys, token revocation, or a live `salonId` migration.

No production IAM, Firestore, Auth, Storage, billing, or backup resources were inspected or modified while preparing this list.

| Item | Current local evidence | Required read-only review | Stop condition |
|---|---|---|---|
| IAM | Application authorization is enforced in Firestore rules and server handlers. Production IAM was not inspected. | Confirm Cloud Run, Firebase Admin, Firestore, Storage, and Secret Manager principals have least privilege. Confirm no user-facing service account can bypass rules. | Any unused owner-level key, overly broad runtime identity, or missing audit logging. |
| Backup restoration | No backup, PITR, delete-protection, or restore test was run. | Confirm scheduled exports or backups exist for the named database, PITR and delete protection settings, and a documented restore target that is not production. Perform restore only in an isolated project after separate approval. | Missing backups, untested restore, or restore that would overwrite production. |
| `APP_URL` | Avatar URLs use configured `APP_URL` only when it is a trusted origin. Placeholder values fall back to `/api/avatars/:uid`. Production `APP_URL` was not inspected. | Confirm the deployed service sets `APP_URL` to the canonical HTTPS origin and that private avatar links do not use request host or forwarded-host headers. | Placeholder `MY_APP_URL`, HTTP origin, or host-header derived avatar URLs. |
| Avatar download tokens | Private avatars are stored at `users/{uid}/avatar`. Authorized reads go through `GET /api/avatars/:uid`. `scripts/revoke-private-avatar-tokens.mjs` is dry-run by default and was not executed. | Inventory private avatar objects for residual download tokens without printing token values. Do not revoke tokens until authenticated avatar access is verified and a separate approval is given. | Residual tokens that allow unauthenticated reads of private avatars. |
| Appointment indexes | Booking and owner reschedule query `appointments` by `salonId` + `stylistId` + `date`. `firestore.indexes.json` currently lists `salonId` + `status` and `customerId` + `salonId` only. Emulator booking succeeded because indexes are created automatically. | Confirm whether the production composite index `salonId` + `stylistId` + `date` exists and is ready. Do not deploy indexes from this pass. | Production booking queries failing closed, or relying on an undeclared index. |
| Legacy enrollment credentials | Missing, invalid, expired, and revoked booking links fail closed. `npm run inventory:legacy-enrollment-links` is read-only and refuses production scans unless `--read-only-production` is later authorized. Production records were not read. | After separate authorization, run the read-only inventory and review unused legacy links. Do not backfill expiry or revoke records from this checklist. | Unused legacy credentials that remain usable, or any write during inventory. |
| `salonId` migration | Authorization fails closed when `salonId` is missing. `npm run migrate:salon-id:dry-run` refuses production scans and never assigns `truelengths-main`. No live migration was run. | After separate authorization, review a dry-run or staging export. Resolve every ambiguous record by hand. Do not execute writes from this checklist. | Any default-salon backfill, ambiguous ownership, or live write without a reviewed plan. |

## Out of scope for this checklist

- Merging PR #23
- Deploying application, rules, or indexes
- Changing branch protection
- Enabling gift-card purchasing
- Reading or modifying production customer data

A later pilot decision still requires independent verification of the remediated commit, hosted `verify` and `security` success, and an authorized review of the unverified items above.
