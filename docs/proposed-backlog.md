# Proposed development backlog

These tickets are proposals only. None of them is approved. Do not add the `approved` label unless the owner explicitly approves that ticket.

Priority order: pilot readiness, existing functionality, reliability, user experience, automated testing.

| ID | Priority | Category | Proposal | Trial-safe |
| --- | --- | --- | --- | --- |
| TL-01 | P0 | Pilot readiness | Repair post-verification customer session entry so a newly verified customer does not need a reload. | No |
| TL-02 | P0 | Pilot readiness | Add owner disable and reactivate controls for customer accounts through the existing admin APIs. | No |
| TL-03 | P1 | Existing functionality | Fail closed in the registration UI when a public salon URL is unknown. | Yes, UI only |
| TL-04 | P1 | Existing functionality | Show the 60-minute duration fallback when a service has no `durationMinutes`. | Yes, display only |
| TL-05 | P2 | Reliability | Add conservative browser security headers without breaking the current client. | No |
| TL-06 | P2 | User experience | Keep booking and stylist primary actions reachable above the fixed bottom navigation. | Yes, layout only |
| TL-07 | P2 | User experience | Restore `README.md` with local setup from existing docs. No secrets or production operations. | Yes, documentation only |
| TL-08 | P2 | Automated testing | Run existing `test:password-reset`, `test:availability`, and `test:stylist-directory` in CI. | Yes, CI only |
| TL-09 | P3 | Automated testing | Repair `tests/stagingReadiness.emulator.mjs`, which fails with a Firestore permission error during setup, and `tests/firebase.staging.json`, which the current Firebase CLI rejects. Then add a documented local script. | Yes, test harness only |
| TL-10 | P3 | Reliability | Reduce the large frontend bundle with portal-level code splitting. | No |
| TL-11 | P3 | Existing functionality | Design a trusted appointment-reminder scheduler. Implementation stays unapproved. | No |

## Recommended trial ticket

**TL-07 — Restore `README.md` with local setup from existing docs.**

This is documentation only. It does not change production behavior, CI gates, or authorization. It is prepared as [issue #25](https://github.com/JCuff-create/True-lengths-/issues/25), labeled `proposed`. It is not labeled `approved`.

## Out of scope for autonomous agents

These remain owner decisions and are not proposed as agent tickets:

- Merge or deploy
- Production index deploy
- Production data inspection or writes
- `salonId` migration
- Avatar token revocation
- Branch protection changes
- Gift-card purchasing enablement
