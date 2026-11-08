import type { RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { createHash } from 'node:crypto';
import { MAX_LOYALTY_POINTS, tierForLifetime, validPoints, type LoyaltyTier } from '../lib/loyaltyPolicy';

class LoyaltyError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
const fail = (status: number, code: string, message: string): never => { throw new LoyaltyError(status, code, message); };
const id = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const salon = (profile: Record<string, unknown>) => profile.salonId;
const sameSalon = (data: Record<string, unknown>, salonId: unknown) => {
  if (!id(salonId) || salon(data) !== salonId) fail(403, 'LOYALTY_FORBIDDEN', 'Explicit matching salon membership is required.');
};
function balance(profile: Record<string, unknown>) {
  const points = profile.loyaltyPoints ?? 0;
  const tier = profile.loyaltyTier ?? 'Gold';
  const lifetime = profile.loyaltyLifetimePoints ?? Math.max(Number(points), tier === 'Diamond' ? 1000 : tier === 'Platinum' ? 500 : 0);
  if (!validPoints(points) || !validPoints(lifetime) || lifetime < points || !['Gold', 'Platinum', 'Diamond'].includes(String(tier))) {
    return fail(409, 'LOYALTY_DATA_INVALID', 'The loyalty account needs review by the salon owner.');
  }
  return { points, lifetime, tier: tier as LoyaltyTier };
}
function cents(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1000000 || Math.abs(value * 100 - Math.round(value * 100)) > 0.000001) {
    return fail(409, 'INVALID_SERVICE_PRICE', 'The appointment price needs review before completion.');
  }
  return Math.round(value * 100);
}
function upgradedTier(current: LoyaltyTier, lifetime: number): LoyaltyTier {
  const tiers: LoyaltyTier[] = ['Gold', 'Platinum', 'Diamond'];
  return tiers[Math.max(tiers.indexOf(current), tiers.indexOf(tierForLifetime(lifetime)))];
}

export function createLoyaltyHandler(options: {
  db: Firestore; verifyToken: (token: string) => Promise<{ uid: string }>;
  operation: 'redeem' | 'status'; timeoutMs?: number;
}): RequestHandler {
  return async (req, res) => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new LoyaltyError(504, 'LOYALTY_TIMEOUT', 'The request was not confirmed. Retry the same operation to avoid duplicates.')); }, options.timeoutMs ?? 15000);
    });
    try {
      const result = await Promise.race([deadline, (async () => {
        const token = req.header('authorization')?.match(/^Bearer (\S+)$/)?.[1];
        if (!token) return fail(401, 'AUTH_REQUIRED', 'Sign in to manage loyalty rewards.');
        let uid: string;
        try { ({ uid } = await options.verifyToken(token)); }
        catch { return fail(401, 'AUTH_REQUIRED', 'Your session expired. Sign in again.'); }
        controller.signal.throwIfAborted();
        if (!id(uid)) return fail(401, 'AUTH_REQUIRED', 'Sign in again.');
        const body = req.body || {};
        const requestId = body.requestId;
        const rewardId = body.rewardId;
        const appointmentId = req.params.appointmentId;
        if (options.operation === 'redeem' && (!id(rewardId) || typeof requestId !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId))) {
          return fail(400, 'INVALID_REDEMPTION', 'Choose a valid reward and redemption request.');
        }
        if (options.operation === 'status' && (!id(appointmentId) || !['upcoming', 'in_progress', 'completed'].includes(body.status))) {
          return fail(400, 'INVALID_APPOINTMENT', 'Choose a valid appointment and service status.');
        }
        const eventId = options.operation === 'redeem'
          ? `redeem_${createHash('sha256').update(`${uid}:${requestId}`).digest('hex')}`
          : `award_${createHash('sha256').update(String(appointmentId)).digest('hex')}`;
        const actorRef = options.db.doc(`users/${uid}`);
        const eventRef = options.db.doc(`loyaltyTransactions/${eventId}`);
        return options.db.runTransaction(async (transaction) => {
          const [actorSnapshot, eventSnapshot] = await transaction.getAll(actorRef, eventRef);
          controller.signal.throwIfAborted();
          const actor = actorSnapshot.data();
          if (!actor || actor.status !== 'active' || typeof salon(actor) !== 'string' || !id(salon(actor))) {
            return fail(403, 'LOYALTY_FORBIDDEN', 'An active salon account is required.');
          }
          const event = eventSnapshot.data();
          if (options.operation === 'redeem') {
            if (actor.role !== 'customer') return fail(403, 'LOYALTY_FORBIDDEN', 'Only customers can redeem their own rewards.');
            if (event) {
              if (event.customerUid !== uid || event.rewardId !== rewardId || event.salonId !== salon(actor)) return fail(409, 'REDEMPTION_CONFLICT', 'This request was already used for another reward.');
              return { ...event.receipt, replayed: true };
            }
            const reward = (await transaction.get(options.db.doc(`loyaltyRewards/${rewardId}`))).data();
            controller.signal.throwIfAborted();
            if (!reward || reward.active === false) return fail(404, 'REWARD_UNAVAILABLE', 'This reward is no longer available.');
            sameSalon(reward, salon(actor));
            if (!validPoints(reward.pointsRequired) || reward.pointsRequired < 1 || typeof reward.title !== 'string' || !reward.title.trim() || reward.title.length > 200) {
              return fail(409, 'REWARD_INVALID', 'This reward needs review by the salon owner.');
            }
            const current = balance(actor);
            if (current.points < reward.pointsRequired) return fail(409, 'INSUFFICIENT_POINTS', 'Not enough loyalty points for this reward.');
            const remaining = current.points - reward.pointsRequired;
            const receipt = { transactionId: eventId, rewardId, rewardTitle: reward.title, pointsSpent: reward.pointsRequired, balance: remaining, tier: current.tier };
            controller.signal.throwIfAborted();
            transaction.update(actorRef, { loyaltyPoints: remaining, loyaltyLifetimePoints: current.lifetime, loyaltyTier: current.tier, updatedAt: FieldValue.serverTimestamp() });
            transaction.create(eventRef, { type: 'redemption', actorUid: uid, customerUid: uid, salonId: salon(actor), rewardId,
              rewardSnapshot: { title: reward.title, pointsRequired: reward.pointsRequired, category: typeof reward.category === 'string' ? reward.category : null,
                discountValue: typeof reward.discountValue === 'number' && Number.isFinite(reward.discountValue) ? reward.discountValue : null },
              pointsDelta: -reward.pointsRequired, receipt, createdAt: FieldValue.serverTimestamp() });
            transaction.create(options.db.doc(`users/${uid}/notifications/${eventId}`), {
              id: eventId, recipientUid: uid, salonId: salon(actor), targetRole: 'customer', type: 'loyalty_reward',
              title: 'Reward redeemed', message: `${reward.title}. Reference: ${eventId}.`, timestamp: new Date().toISOString(), read: false,
            });
            return { ...receipt, replayed: false };
          }
          if (!['owner', 'stylist'].includes(String(actor.role))) return fail(403, 'LOYALTY_FORBIDDEN', 'Only authorized staff can update service status.');
          const appointmentRef = options.db.doc(`appointments/${appointmentId}`);
          const appointment = (await transaction.get(appointmentRef)).data();
          controller.signal.throwIfAborted();
          if (!appointment) return fail(404, 'APPOINTMENT_NOT_FOUND', 'Appointment no longer exists.');
          sameSalon(appointment, salon(actor));
          if (actor.role === 'stylist' && appointment.stylistId !== uid) return fail(403, 'LOYALTY_FORBIDDEN', 'Only the assigned stylist or salon owner can complete this service.');
          if (event) {
            if (body.status !== 'completed' || appointment.status !== 'completed') return fail(409, 'APPOINTMENT_FINALIZED', 'A completed service cannot be reopened.');
            return { ...event.receipt, replayed: true };
          }
          if (!['upcoming', 'in_progress'].includes(appointment.status)) return fail(409, 'APPOINTMENT_FINALIZED', 'This appointment is already completed or canceled; no retroactive points were awarded.');
          if (body.status !== 'completed') {
            transaction.update(appointmentRef, { status: body.status, updatedAt: FieldValue.serverTimestamp() });
            return { status: body.status, pointsAwarded: 0, replayed: false };
          }
          if (!id(appointment.serviceId) || !id(appointment.customerId)) return fail(409, 'APPOINTMENT_INVALID', 'The appointment details need review before completion.');
          const [serviceSnapshot, customerSnapshot] = await transaction.getAll(
            options.db.doc(`services/${appointment.serviceId}`), options.db.doc(`users/${appointment.customerId}`));
          controller.signal.throwIfAborted();
          const service = serviceSnapshot.data();
          if (!service) return fail(409, 'INVALID_SERVICE_PRICE', 'The service catalog entry is missing. Review the appointment before completion.');
          sameSalon(service, salon(actor));
          const serviceCents = cents(service.price);
          if (cents(appointment.price) !== serviceCents) return fail(409, 'INVALID_SERVICE_PRICE', 'The booked price differs from the service catalog. Review it before completion.');
          const customer = customerSnapshot.data();
          let awarded = 0;
          if (customer) sameSalon(customer, salon(actor));
          if (customer?.role === 'customer' && customer.status === 'active') {
            const current = balance(customer);
            awarded = Math.floor(serviceCents / 100);
            if (current.points + awarded > MAX_LOYALTY_POINTS || current.lifetime + awarded > MAX_LOYALTY_POINTS) return fail(409, 'LOYALTY_DATA_INVALID', 'The loyalty balance is outside the supported range.');
            transaction.update(customerSnapshot.ref, { loyaltyPoints: current.points + awarded, loyaltyLifetimePoints: current.lifetime + awarded,
              loyaltyTier: upgradedTier(current.tier, current.lifetime + awarded), updatedAt: FieldValue.serverTimestamp() });
          }
          controller.signal.throwIfAborted();
          const receipt = { transactionId: eventId, appointmentId, status: 'completed', pointsAwarded: awarded };
          transaction.update(appointmentRef, { status: 'completed', loyaltyAwardId: eventId, loyaltyPointsAwarded: awarded,
            completedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() });
          transaction.create(eventRef, { type: 'award', actorUid: uid, customerUid: appointment.customerId, salonId: salon(actor), appointmentId,
            serviceId: appointment.serviceId, serviceCents, pointsDelta: awarded, receipt, createdAt: FieldValue.serverTimestamp() });
          return { ...receipt, replayed: false };
        }, { maxAttempts: 5 });
      })()]);
      res.json(result);
    } catch (error) {
      if (error instanceof LoyaltyError) res.status(error.status).json({ error: { code: error.code, message: error.message } });
      else { console.error('Loyalty operation failed'); res.status(503).json({ error: { code: 'LOYALTY_UNAVAILABLE', message: 'The operation was not confirmed. Retry the same request to avoid duplicates.' } }); }
    } finally { clearTimeout(timer!); controller.abort(); }
  };
}
