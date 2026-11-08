import type { RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { createHash } from 'node:crypto';

class NotificationError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const fail = (status: number, message: string): never => { throw new NotificationError(status, message); };
const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const roles = ['customer', 'stylist', 'owner'];

// All recipient identities and salon membership are resolved from server records.
// Clients never write deliveries or share a mutable read/dismiss flag.
export function createNotificationHandler(options: {
  db: Firestore; verifyToken: (token: string) => Promise<{ uid: string }>;
}): RequestHandler {
  return async (req, res) => {
    try {
      const token = req.header('authorization')?.match(/^Bearer (\S+)$/)?.[1];
      if (!token) return fail(401, 'Sign in to send notifications.');
      let uid: string;
      try { ({ uid } = await options.verifyToken(token)); }
      catch { return fail(401, 'Sign in again.'); }
      if (!validId(uid)) return fail(401, 'Sign in again.');
      const body = req.body || {};
      if (['salonId', 'recipientUid', 'recipientUids', 'senderUid'].some((key) => key in body)) {
        return fail(400, 'Recipients and salon membership are resolved by the server.');
      }
      const { type, appointmentId, requestId, targetRole } = body;
      const appointmentType = ['booking_confirmation', 'new_booking', 'status_update'].includes(type);
      if (!appointmentType && !['general', 'inventory_alert'].includes(type)) return fail(400, 'Unsupported notification type.');
      if (appointmentType && !validId(appointmentId)) return fail(400, 'A valid appointment is required.');
      if (!appointmentType && (typeof requestId !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId))) {
        return fail(400, 'A UUID retry ID is required.');
      }
      const result = await options.db.runTransaction(async (transaction) => {
        const actor = (await transaction.get(options.db.doc(`users/${uid}`))).data();
        if (!actor || actor.status !== 'active' || !roles.includes(actor.role) || !validId(actor.salonId)) {
          return fail(403, 'Active, explicit salon membership is required.');
        }
        const salonId = actor.salonId;
        let title: string;
        let message: string;
        let candidates: string[];
        let event: string;
        if (appointmentType) {
          const appointment = (await transaction.get(options.db.doc(`appointments/${appointmentId}`))).data();
          if (!appointment || appointment.salonId !== salonId) return fail(403, 'Appointment is outside your authorized salon.');
          const ownsBooking = actor.role === 'customer' && appointment.customerId === uid;
          const managesBooking = actor.role === 'owner' || (actor.role === 'stylist' && appointment.stylistId === uid);
          if (!ownsBooking && !managesBooking) return fail(403, 'You cannot send messages for this appointment.');
          if (type === 'status_update') {
            if (!['upcoming', 'in_progress', 'completed', 'canceled'].includes(appointment.status) ||
              (ownsBooking && appointment.status !== 'canceled')) return fail(403, 'Only staff may send service status updates.');
          } else if (appointment.status !== 'upcoming') return fail(409, 'Booking notifications require an upcoming appointment.');
          title = type === 'new_booking' ? 'New booking assigned' : type === 'status_update' ? 'Appointment status updated' : 'Appointment confirmed';
          message = `Appointment status: ${String(appointment.status)}. Open your appointments for details.`;
          if (type === 'new_booking') {
            const owners = await transaction.get(options.db.collection('users').where('salonId', '==', salonId).where('role', '==', 'owner').limit(401));
            if (owners.size > 400) return fail(409, 'Too many recipients for one delivery.');
            candidates = [...owners.docs.filter((doc) => doc.data().status === 'active').map((doc) => doc.id), appointment.stylistId];
          } else candidates = [appointment.customerId];
          event = JSON.stringify([type, appointmentId, appointment.status]);
        } else {
          // Free-form staff announcements and stock alerts are owner-only.
          if (actor.role !== 'owner') return fail(403, 'Only salon owners may send announcements or stock alerts.');
          if (![...roles, 'all'].includes(targetRole) || (type === 'inventory_alert' && !['owner', 'stylist'].includes(targetRole))) {
            return fail(400, 'Choose an authorized audience for this message type.');
          }
          if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 120 ||
            typeof body.message !== 'string' || !body.message.trim() || body.message.length > 4000) return fail(400, 'Enter a valid title and message.');
          title = body.title.trim(); message = body.message.trim();
          let audience = options.db.collection('users').where('salonId', '==', salonId).where('status', '==', 'active');
          if (targetRole !== 'all') audience = audience.where('role', '==', targetRole);
          const snapshot = await transaction.get(audience.limit(401));
          if (snapshot.size > 400) return fail(409, 'This audience exceeds 400 recipients; nothing was sent.');
          candidates = snapshot.docs.filter((doc) => roles.includes(doc.data().role)).map((doc) => doc.id);
          event = JSON.stringify([uid, requestId]);
        }
        const recipients = [...new Set(candidates.filter(validId))];
        if (!recipients.length) return fail(409, 'No eligible recipients.');
        const profiles = await transaction.getAll(...recipients.map((recipient) => options.db.doc(`users/${recipient}`)));
        // A foreign linked recipient invalidates the whole operation, never a partial send.
        if (profiles.some((profile) => profile.data()?.salonId !== salonId)) return fail(403, 'A recipient does not belong to your salon.');
        if (appointmentType && profiles.some((profile) => type === 'new_booking'
          ? !['owner', 'stylist'].includes(profile.data()?.role)
          : profile.data()?.role !== 'customer')) return fail(403, 'The appointment recipient has an invalid role.');
        const active = profiles.filter((profile) => profile.data()?.status === 'active' && roles.includes(profile.data()?.role));
        if (active.length > 400) return fail(409, 'Too many recipients; nothing was sent.');
        if (!active.length) return fail(409, 'No active recipients.');
        const eventId = `notice_${createHash('sha256').update(JSON.stringify([salonId, event])).digest('hex')}`;
        const receiptRef = options.db.doc(`notificationEvents/${eventId}`);
        const digest = createHash('sha256').update(JSON.stringify([type, title, message, targetRole ?? null])).digest('hex');
        const previous = (await transaction.get(receiptRef)).data();
        if (previous) {
          if (previous.digest !== digest) return fail(409, 'This retry ID was used for different content.');
          return { delivered: previous.delivered, replayed: true };
        }
        const timestamp = new Date().toISOString();
        for (const profile of active) {
          transaction.create(options.db.doc(`users/${profile.id}/notifications/${eventId}`), {
            id: eventId, recipientUid: profile.id, senderUid: uid, salonId, type, title, message,
            targetRole: profile.data()!.role, timestamp, read: false,
          });
        }
        transaction.create(receiptRef, { salonId, senderUid: uid, digest, delivered: active.length, timestamp });
        return { delivered: active.length, replayed: false };
      }, { maxAttempts: 5 });
      res.json(result);
    } catch (error) {
      if (error instanceof NotificationError) res.status(error.status).json({ error: error.message });
      else { console.error('Notification delivery failed'); res.status(503).json({ error: 'Delivery was not confirmed. Retry the same request.' }); }
    }
  };
}
