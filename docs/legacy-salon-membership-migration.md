# Legacy salon membership migration

This procedure is prepared for review. It has not been executed against production.

Authorization now fails closed when `salonId` is missing or ambiguous. Historical documents are preserved. They are not rewritten by application reads, and they are not assigned `truelengths-main` by default.

## Review before any write

1. Export the named production database and confirm the export succeeded.
2. Run the existing dry-run only:

```bash
npm run migrate:salon-id:dry-run
```

3. Review every record classified as `propose` or `ambiguous`.
4. Do not apply a live migration until the reviewed list is approved.

## Fail-closed behavior after this change

- A user without an explicit `salonId` cannot read salon records, book, or manage inventory.
- A business record without an explicit `salonId` is not treated as belonging to `truelengths-main`.
- Client inventory helpers reject missing owner or item membership.

## Proposed live steps, if later approved

1. Keep gift-card purchasing disabled.
2. Re-export production data.
3. Apply only the reviewed `salonId` assignments from the dry-run report.
4. Re-scan for remaining missing or ambiguous membership.
5. Confirm owners, stylists, and customers can read only their explicit salon.

Do not delete historical records as part of this migration.
