import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { AiAccessError, type AiActor } from '../aiAccess';
import { estimateCostMicros, type AiRuntimeConfig } from './config';

export type SpendReservation = { month: string; reservedMicros: number };

export function createAiBudget(options: {
  db: Firestore;
  config: Pick<AiRuntimeConfig, 'salonMonthlySpendCents' | 'appMonthlySpendCents' | 'inputUsdPerMillion' | 'outputUsdPerMillion'>;
  now?: () => number;
}) {
  const now = options.now || Date.now;
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const monthKey = () => new Date(now()).toISOString().slice(0, 7);
  const centsToMicros = (cents: number) => cents * 10_000;

  return {
    estimate: (usage: { inputTokens: number; outputTokens: number }) => estimateCostMicros(usage, options.config),
    async reserve(actor: AiActor, micros: number, signal: AbortSignal): Promise<SpendReservation> {
      if (!Number.isSafeInteger(micros) || micros < 1) throw new AiAccessError(413, 'AI_INPUT_TOO_LARGE', 'This conversation is too long. Start a new chat.');
      signal.throwIfAborted();
      const month = monthKey();
      const salonRef = options.db.doc(`aiUsage/spend_salon_${hash(actor.salonId)}_${month}`);
      const appRef = options.db.doc(`aiUsage/spend_app_${month}`);
      await options.db.runTransaction(async (transaction) => {
        const [salonSnap, appSnap] = await transaction.getAll(salonRef, appRef);
        signal.throwIfAborted();
        const salonUsed = Number(salonSnap.data()?.estimatedCostMicros) || 0;
        const appUsed = Number(appSnap.data()?.estimatedCostMicros) || 0;
        if (![salonUsed, appUsed].every((value) => Number.isSafeInteger(value) && value >= 0)) throw new Error('Invalid spend counter');
        if (salonUsed + micros > centsToMicros(options.config.salonMonthlySpendCents)
          || appUsed + micros > centsToMicros(options.config.appMonthlySpendCents)) {
          throw new AiAccessError(429, 'AI_BUDGET_EXHAUSTED', 'The monthly AI spending limit has been reached. Basic salon questions remain available.', 3600);
        }
        const stamp = {
          month,
          estimatedCostMicros: 0,
          reservedCostMicros: 0,
          inputTokens: 0,
          outputTokens: 0,
          requests: 0,
          expiresAt: new Date(Date.parse(`${month}-01T00:00:00Z`) + 40 * 86400000),
        };
        transaction.set(salonRef, {
          ...stamp,
          ...(salonSnap.data() || {}),
          estimatedCostMicros: salonUsed + micros,
          reservedCostMicros: (Number(salonSnap.data()?.reservedCostMicros) || 0) + micros,
          requests: (Number(salonSnap.data()?.requests) || 0) + 1,
          month,
        }, { merge: true });
        transaction.set(appRef, {
          ...stamp,
          ...(appSnap.data() || {}),
          estimatedCostMicros: appUsed + micros,
          reservedCostMicros: (Number(appSnap.data()?.reservedCostMicros) || 0) + micros,
          requests: (Number(appSnap.data()?.requests) || 0) + 1,
          month,
        }, { merge: true });
      }, { maxAttempts: 5 });
      signal.throwIfAborted();
      return { month, reservedMicros: micros };
    },
    async record(actor: AiActor, reservation: SpendReservation, usage: { inputTokens: number; outputTokens: number }) {
      const actual = estimateCostMicros(usage, options.config);
      const salonRef = options.db.doc(`aiUsage/spend_salon_${hash(actor.salonId)}_${reservation.month}`);
      const appRef = options.db.doc(`aiUsage/spend_app_${reservation.month}`);
      await options.db.runTransaction(async (transaction) => {
        const [salonSnap, appSnap] = await transaction.getAll(salonRef, appRef);
        const apply = (snapshot: typeof salonSnap) => {
          const data = snapshot.data() || {};
          const reserved = Number(data.reservedCostMicros) || 0;
          const estimated = Number(data.estimatedCostMicros) || 0;
          return {
            reservedCostMicros: Math.max(0, reserved - reservation.reservedMicros),
            estimatedCostMicros: Math.max(0, estimated - reservation.reservedMicros + actual),
            inputTokens: (Number(data.inputTokens) || 0) + Math.max(0, usage.inputTokens),
            outputTokens: (Number(data.outputTokens) || 0) + Math.max(0, usage.outputTokens),
          };
        };
        transaction.set(salonRef, apply(salonSnap), { merge: true });
        transaction.set(appRef, apply(appSnap), { merge: true });
      }, { maxAttempts: 5 });
    },
  };
}

export type AiBudget = ReturnType<typeof createAiBudget>;
