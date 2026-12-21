# Notification authorization

This is the second change, stacked after profile/loyalty protections. No production data migration or deployment is included.

## Sender policy

`POST /api/notifications/send` verifies a Firebase token with revocation checking. The transaction rereads the active sender's explicit salon membership. Browser-supplied salon, sender and recipient IDs are rejected.

| Type | Authorized sender | Recipients and content |
| --- | --- | --- |
| `general` | Active owner | Active members of the owner's verified salon matching the selected role, or all roles. Owner-authored title/message. |
| `inventory_alert` | Active owner | Active owners or stylists in that salon; customer/all audiences are rejected. |
| `booking_confirmation` | Booking customer, assigned stylist, or salon owner | The linked active customer, with an explicit matching salon. Server-authored upcoming-booking message. |
| `new_booking` | Booking customer, assigned stylist, or salon owner | Assigned active staff and active salon owners. Server-authored upcoming-booking message. |
| `status_update` | Assigned stylist or salon owner; booking customer only for a canceled appointment | The linked active customer. The server uses the stored status and fixed message text, never browser-authored content. |
| `loyalty_reward` | Trusted loyalty transaction only | The customer whose redemption committed. The public send API rejects this type. |

Appointment sender authorization comes from the stored appointment, not client role/identity claims. Foreign recipients invalidate the complete delivery. Missing explicit membership fails closed. Generic announcements are limited to 400 recipients per operation and use a UUID retry ID; appointment notifications use a deterministic event key. Transactional receipts prevent retries from duplicating deliveries or restoring a recipient's dismissed message. Reusing an announcement retry ID with changed content fails.

The existing marketing endpoint remains owner-only and sends only to active customers with explicit matching membership. It queries by salon and rereads sender/recipient membership inside the delivery transaction. AI marketing-copy authorization remains in the existing AI access layer.

## Private inboxes

All durable deliveries use `users/{recipientUid}/notifications/{id}`. Client creation is denied, including owner clients. Recipients may read/list their own inbox, update only the boolean `read`, and delete their own delivery to dismiss it. Sender, audience, content and salon fields are immutable to clients. One recipient's dismissal never deletes another recipient's copy or the server receipt.

Top-level legacy `notifications` client access is denied. The frontend no longer subscribes to or changes shared messages. Profile saves, catalog changes and other local success feedback remain ephemeral local toasts; they are not broadcast announcements. Appointment notices use the trusted API. A repeated confirmation/reminder for the same appointment state is deliberately deduplicated; scheduled recurring reminders require a future trusted scheduling operation.

## Legacy review and release verification

Do not infer membership from a missing salon ID or silently assign the original salon. Review legacy records against trusted enrollment/ownership records, produce an explicit proposed record-to-salon mapping, obtain owner review, then implement a separately authorized, backed-up, dry-run-first migration. Existing shared notifications have no trustworthy per-recipient read state. Archive them or create owner-approved private deliveries from verified recipient membership; do not copy the shared `read` flag as personal state. No such migration runs in this change.

Run lint, build, focused loyalty/marketing unit tests and `npm run test:rules`. The latter exercises real Firestore emulator rules and local HTTP handlers, including concurrent sends, forged identities, foreign salons, message tampering, membership changes during delivery, and independent dismissal. Token verification is injected in emulator API tests: real Firebase revocation, deployed named-database routing, IAM, required indexes and coordinated frontend/backend/rules release still require isolated staging verification. No production data is needed for those checks.
