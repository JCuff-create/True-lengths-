import type { RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { randomUUID } from 'node:crypto';
import { buildBookableTimes } from '../lib/stylistAvailability';
import type { Stylist } from '../types';

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

type Options = {
  db: Firestore;
  verifyToken: (token: string) => Promise<{ uid: string }>;
};

function bearer(header?: string) {
  return header?.match(/^Bearer (\S+)$/)?.[1] || null;
}

function explicitSalon(value: unknown): string | null {
  return typeof value === 'string' && ID.test(value) ? value : null;
}

function parseDisplayTime(time: string): number | null {
  const match = time.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const suffix = match[3].toUpperCase();
  if (hour < 1 || hour > 12 || minute > 59) return null;
  if (suffix === 'AM') hour = hour === 12 ? 0 : hour;
  else hour = hour === 12 ? 12 : hour + 12;
  return hour * 60 + minute;
}

function overlaps(startA: number, durationA: number, startB: number, durationB: number) {
  return startA < startB + durationB && startB < startA + durationA;
}

function stylistEligible(stylist: Record<string, unknown>, service: Record<string, unknown>) {
  const specialties = Array.isArray(stylist.specialties) ? stylist.specialties.filter((item) => typeof item === 'string') : [];
  if (specialties.length === 0) return true;
  return specialties.includes(String(service.category || '')) || specialties.includes(String(service.name || ''));
}

export function createAppointmentHandlers(options: Options) {
  const book: RequestHandler = async (req, res) => {
    const token = bearer(req.header('authorization'));
    if (!token) return res.status(401).json({ error: 'Sign in to book an appointment.' });
    let uid: string;
    try { ({ uid } = await options.verifyToken(token)); }
    catch { return res.status(401).json({ error: 'Your session expired. Sign in again.' }); }

    const actor = (await options.db.doc(`users/${uid}`).get()).data();
    const salonId = explicitSalon(actor?.salonId);
    if (!actor || actor.status !== 'active' || !salonId || !['customer', 'stylist', 'owner'].includes(actor.role)) {
      return res.status(403).json({ error: 'An active salon membership is required to book.' });
    }

    const serviceId = String(req.body?.serviceId || '').trim();
    const stylistId = String(req.body?.stylistId || '').trim();
    const date = String(req.body?.date || '').trim();
    const time = String(req.body?.time || '').trim();
    const notes = String(req.body?.notes || '').trim();
    const customerId = actor.role === 'customer' ? uid : String(req.body?.customerId || '').trim();
    if (!ID.test(serviceId) || !ID.test(stylistId) || !ID.test(customerId) || !DATE.test(date) || !time || notes.length > 2000) {
      return res.status(400).json({ error: 'A valid service, stylist, customer, date, and time are required.' });
    }
    if (req.body?.salonId != null || req.body?.price != null || req.body?.status != null) {
      return res.status(400).json({ error: 'Salon, price, and status are assigned by the server.' });
    }
    if (actor.role === 'stylist' && stylistId !== uid) {
      return res.status(403).json({ error: 'Stylists can book only their own calendar.' });
    }

    try {
      const appointment = await options.db.runTransaction(async (transaction) => {
        const [customerSnap, stylistUserSnap, stylistSnap, publicSnap, serviceSnap] = await Promise.all([
          transaction.get(options.db.doc(`users/${customerId}`)),
          transaction.get(options.db.doc(`users/${stylistId}`)),
          transaction.get(options.db.doc(`stylists/${stylistId}`)),
          transaction.get(options.db.doc(`publicStylists/${stylistId}`)),
          transaction.get(options.db.doc(`services/${serviceId}`)),
        ]);
        const customer = customerSnap.data();
        const stylistUser = stylistUserSnap.data();
        const stylist = stylistSnap.data();
        const publicStylist = publicSnap.data();
        const service = serviceSnap.data();
        const walkIn = actor.role !== 'customer' && !customerSnap.exists;
        if (!walkIn && (!customerSnap.exists || customer?.role !== 'customer' || customer.status !== 'active' || customer.salonId !== salonId)) {
          throw Object.assign(new Error('The customer is not an active member of this salon.'), { status: 403 });
        }
        if (actor.role === 'customer' && customerId !== uid) {
          throw Object.assign(new Error('Customers can book only for themselves.'), { status: 403 });
        }
        if (!stylistUserSnap.exists || stylistUser?.role !== 'stylist' || stylistUser.status !== 'active' || stylistUser.salonId !== salonId) {
          throw Object.assign(new Error('The stylist is not an active member of this salon.'), { status: 403 });
        }
        if (!stylistSnap.exists || stylist?.salonId !== salonId || stylist.active === false || publicStylist?.active === false) {
          throw Object.assign(new Error('This stylist is not available for booking.'), { status: 409 });
        }
        if (!serviceSnap.exists || service?.salonId !== salonId || typeof service.price !== 'number') {
          throw Object.assign(new Error('This service is not offered by the salon.'), { status: 409 });
        }
        if (!stylistEligible(stylist, service)) {
          throw Object.assign(new Error('This stylist does not offer the selected service.'), { status: 409 });
        }
        const durationMinutes = Number(service.durationMinutes) > 0 ? Number(service.durationMinutes) : 60;
        const bookable = buildBookableTimes({ ...(stylist as Stylist), id: stylistId }, date, durationMinutes);
        if (!bookable.includes(time)) {
          throw Object.assign(new Error('That time is outside the stylist booking hours.'), { status: 409 });
        }
        const start = parseDisplayTime(time);
        if (start == null) throw Object.assign(new Error('Choose a valid appointment time.'), { status: 400 });

        const existing = await transaction.get(
          options.db.collection('appointments').where('salonId', '==', salonId).where('stylistId', '==', stylistId).where('date', '==', date)
        );
        for (const doc of existing.docs) {
          const other = doc.data();
          if (other.status === 'canceled') continue;
          const otherStart = parseDisplayTime(String(other.time || ''));
          const otherDuration = Number(other.durationMinutes) > 0 ? Number(other.durationMinutes) : 60;
          if (otherStart != null && overlaps(start, durationMinutes, otherStart, otherDuration)) {
            throw Object.assign(new Error('That time is no longer available.'), { status: 409 });
          }
        }

        const id = `apt-${randomUUID()}`;
        const record = {
          id,
          customerId,
          customerName: walkIn ? String(req.body?.customerName || 'Walk-in Client').trim().slice(0, 120) : String(customer.name || 'Customer'),
          customerPhone: walkIn ? String(req.body?.customerPhone || '').trim().slice(0, 40) : String(customer.phone || ''),
          customerAvatar: walkIn ? '' : (typeof customer.avatar === 'string' ? customer.avatar : ''),
          serviceId,
          serviceName: String(service.name || 'Service'),
          price: service.price,
          durationMinutes,
          date,
          time,
          status: 'upcoming',
          stylistId,
          stylistName: String(stylist.name || publicStylist?.name || 'Stylist'),
          notes,
          salonId,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        };
        transaction.create(options.db.doc(`appointments/${id}`), record);
        return record;
      });
      return res.json({ ok: true, appointment: { ...appointment, createdAt: undefined, updatedAt: undefined } });
    } catch (error: any) {
      return res.status(error.status || 500).json({ error: error.message || 'Appointment booking failed.' });
    }
  };

  const update: RequestHandler = async (req, res) => {
    const token = bearer(req.header('authorization'));
    if (!token) return res.status(401).json({ error: 'Sign in to change an appointment.' });
    let uid: string;
    try { ({ uid } = await options.verifyToken(token)); }
    catch { return res.status(401).json({ error: 'Your session expired. Sign in again.' }); }

    const actor = (await options.db.doc(`users/${uid}`).get()).data();
    const salonId = explicitSalon(actor?.salonId);
    if (!actor || actor.status !== 'active' || !salonId || actor.role !== 'owner') {
      return res.status(403).json({ error: 'Only an active salon owner can reassign or reschedule an appointment.' });
    }

    const appointmentId = String(req.params.appointmentId || '').trim();
    if (!ID.test(appointmentId)) return res.status(400).json({ error: 'A valid appointment is required.' });
    if (req.body?.salonId != null || req.body?.price != null || req.body?.status != null || req.body?.customerId != null) {
      return res.status(400).json({ error: 'Salon, price, status, and customer ownership are assigned by the server.' });
    }

    const requestedStylistId = req.body?.stylistId != null ? String(req.body.stylistId).trim() : '';
    const requestedServiceId = req.body?.serviceId != null ? String(req.body.serviceId).trim() : '';
    const requestedDate = req.body?.date != null ? String(req.body.date).trim() : '';
    const requestedTime = req.body?.time != null ? String(req.body.time).trim() : '';
    const requestedNotes = req.body?.notes != null ? String(req.body.notes).trim() : null;
    if (requestedNotes != null && requestedNotes.length > 2000) {
      return res.status(400).json({ error: 'Appointment notes are too long.' });
    }

    try {
      const appointment = await options.db.runTransaction(async (transaction) => {
        const appointmentRef = options.db.doc(`appointments/${appointmentId}`);
        const appointmentSnap = await transaction.get(appointmentRef);
        const current = appointmentSnap.data();
        if (!appointmentSnap.exists || current?.salonId !== salonId) {
          throw Object.assign(new Error('Appointment not found in this salon.'), { status: 404 });
        }
        if (current.status === 'canceled' || current.status === 'completed') {
          throw Object.assign(new Error('Completed or canceled appointments cannot be reassigned.'), { status: 409 });
        }

        const stylistId = requestedStylistId || String(current.stylistId || '');
        const serviceId = requestedServiceId || String(current.serviceId || '');
        const date = requestedDate || String(current.date || '');
        const time = requestedTime || String(current.time || '');
        if (!ID.test(stylistId) || !ID.test(serviceId) || !DATE.test(date) || !time) {
          throw Object.assign(new Error('A valid service, stylist, date, and time are required.'), { status: 400 });
        }

        const [stylistUserSnap, stylistSnap, publicSnap, serviceSnap] = await Promise.all([
          transaction.get(options.db.doc(`users/${stylistId}`)),
          transaction.get(options.db.doc(`stylists/${stylistId}`)),
          transaction.get(options.db.doc(`publicStylists/${stylistId}`)),
          transaction.get(options.db.doc(`services/${serviceId}`)),
        ]);
        const stylistUser = stylistUserSnap.data();
        const stylist = stylistSnap.data();
        const publicStylist = publicSnap.data();
        const service = serviceSnap.data();
        if (!stylistUserSnap.exists || stylistUser?.role !== 'stylist' || stylistUser.status !== 'active' || stylistUser.salonId !== salonId) {
          throw Object.assign(new Error('The stylist is not an active member of this salon.'), { status: 403 });
        }
        if (!stylistSnap.exists || stylist?.salonId !== salonId || stylist.active === false || publicStylist?.active === false) {
          throw Object.assign(new Error('This stylist is not available for booking.'), { status: 409 });
        }
        if (!serviceSnap.exists || service?.salonId !== salonId || typeof service.price !== 'number') {
          throw Object.assign(new Error('This service is not offered by the salon.'), { status: 409 });
        }
        if (!stylistEligible(stylist, service)) {
          throw Object.assign(new Error('This stylist does not offer the selected service.'), { status: 409 });
        }
        const durationMinutes = Number(service.durationMinutes) > 0 ? Number(service.durationMinutes) : 60;
        const bookable = buildBookableTimes({ ...(stylist as Stylist), id: stylistId }, date, durationMinutes);
        if (!bookable.includes(time)) {
          throw Object.assign(new Error('That time is outside the stylist booking hours.'), { status: 409 });
        }
        const start = parseDisplayTime(time);
        if (start == null) throw Object.assign(new Error('Choose a valid appointment time.'), { status: 400 });

        const existing = await transaction.get(
          options.db.collection('appointments').where('salonId', '==', salonId).where('stylistId', '==', stylistId).where('date', '==', date)
        );
        for (const doc of existing.docs) {
          if (doc.id === appointmentId) continue;
          const other = doc.data();
          if (other.status === 'canceled') continue;
          const otherStart = parseDisplayTime(String(other.time || ''));
          const otherDuration = Number(other.durationMinutes) > 0 ? Number(other.durationMinutes) : 60;
          if (otherStart != null && overlaps(start, durationMinutes, otherStart, otherDuration)) {
            throw Object.assign(new Error('That time is no longer available.'), { status: 409 });
          }
        }

        const patch = {
          stylistId,
          stylistName: String(stylist.name || publicStylist?.name || 'Stylist'),
          serviceId,
          serviceName: String(service.name || 'Service'),
          price: service.price,
          durationMinutes,
          date,
          time,
          notes: requestedNotes != null ? requestedNotes : String(current.notes || ''),
          updatedAt: FieldValue.serverTimestamp(),
        };
        transaction.update(appointmentRef, patch);
        return { ...current, ...patch, id: appointmentId };
      });
      return res.json({ ok: true, appointment: { ...appointment, createdAt: undefined, updatedAt: undefined } });
    } catch (error: any) {
      return res.status(error.status || 500).json({ error: error.message || 'Appointment update failed.' });
    }
  };

  return { book, update };
}
