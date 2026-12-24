import type { Firestore } from 'firebase-admin/firestore';
import type { AiActor } from '../aiAccess';
import { WEEKDAYS, formatWorkingTime } from '../../lib/stylistAvailability';
import type { WeeklyAvailability } from '../../types';

export type CatalogService = { name: string; category: string; price: number; durationMinutes: number; description: string };
export type CatalogStylist = { name: string; roleTitle: string; specialties: string[]; hours: string[] };
export type CustomerAppointment = { date: string; time: string; serviceName: string; stylistName: string; status: string };
export type CustomerKnowledge = {
  salonName: string;
  services: CatalogService[];
  stylists: CatalogStylist[];
  hoursNote: string;
  appointments: CustomerAppointment[];
};

const PRICE = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1_000_000 ? value : null;
const TEXT = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function storedHours(availability: unknown): string[] {
  if (!availability || typeof availability !== 'object') return [];
  const weekly = availability as Partial<WeeklyAvailability>;
  return WEEKDAYS.flatMap(({ key, label }) => {
    const day = weekly[key];
    if (!day || typeof day !== 'object') return [];
    if (day.enabled === false) return [`${label}: closed`];
    if (typeof day.start === 'string' && typeof day.end === 'string' && day.start < day.end) {
      return [`${label}: ${formatWorkingTime(day.start)}–${formatWorkingTime(day.end)}`];
    }
    return [];
  });
}

export function createSalonKnowledge(db: Firestore) {
  return {
    async customer(actor: AiActor, signal: AbortSignal): Promise<CustomerKnowledge> {
      signal.throwIfAborted();
      const [salonSnap, servicesSnap, stylistsSnap, appointmentsSnap] = await Promise.all([
        db.doc(`salons/${actor.salonId}`).get(),
        db.collection('services').where('salonId', '==', actor.salonId).limit(101).get(),
        db.collection('publicStylists').where('salonId', '==', actor.salonId).limit(51).get(),
        actor.role === 'customer'
          ? db.collection('appointments').where('salonId', '==', actor.salonId).where('customerId', '==', actor.uid)
            .select('date', 'time', 'serviceName', 'stylistName', 'status').limit(21).get()
          : Promise.resolve(null),
      ]);
      signal.throwIfAborted();
      const services = servicesSnap.docs.slice(0, 100).flatMap((doc) => {
        const data = doc.data();
        const price = PRICE(data.price);
        const name = TEXT(data.name, 100);
        if (!name || price === null) return [];
        return [{
          name,
          category: TEXT(data.category, 60) || 'Service',
          price,
          durationMinutes: typeof data.durationMinutes === 'number' && data.durationMinutes > 0 ? Math.min(data.durationMinutes, 24 * 60) : 0,
          description: TEXT(data.description, 240),
        }];
      });
      const stylists = stylistsSnap.docs.slice(0, 50).flatMap((doc) => {
        const data = doc.data();
        if (data.active === false) return [];
        const name = TEXT(data.name, 80);
        if (!name) return [];
        return [{
          name,
          roleTitle: TEXT(data.roleTitle, 80) || 'Stylist',
          specialties: Array.isArray(data.specialties) ? data.specialties.filter((item: unknown) => typeof item === 'string').map((item: string) => item.slice(0, 60)).slice(0, 8) : [],
          hours: storedHours(data.weeklyAvailability),
        }];
      });
      const appointments = (appointmentsSnap?.docs || []).slice(0, 20).map((doc) => {
        const data = doc.data();
        return {
          date: TEXT(data.date, 32),
          time: TEXT(data.time, 32),
          serviceName: TEXT(data.serviceName, 100),
          stylistName: TEXT(data.stylistName, 80),
          status: TEXT(data.status, 32),
        };
      }).filter((item) => item.date && item.serviceName);
      const hoursFromStylists = stylists.some((stylist) => stylist.hours.length);
      return {
        salonName: TEXT(salonSnap.data()?.name, 80) || 'this salon',
        services,
        stylists,
        hoursNote: hoursFromStylists
          ? 'Published hours come from each active stylist’s stored weekly availability. Open times still have to be confirmed in Book.'
          : 'Salon-wide hours are not stored as a separate record. Check Book for the selected stylist’s available times.',
        appointments,
      };
    },
  };
}

export type SalonKnowledge = ReturnType<typeof createSalonKnowledge>;
