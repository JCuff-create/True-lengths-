import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { AiAccessError, type AiActor } from '../aiAccess';
import { estimateCostMicros, GLOBAL_BUDGET_ALERT_PERCENTS, type AiRuntimeConfig } from './config';
import { verifiedTokenUsage } from './usage';

export type SpendReservation = { month: string; reservedMicros: number };

export function globalBudgetAlertPercent(usedMicros: number, capMicros: number) {
  if (!Number.isSafeInteger(usedMicros) || !Number.isSafeInteger(capMicros) || capMicros < 1) return 0;
  const percent = (usedMicros / capMicros) * 100;
  return [...GLOBAL_BUDGET_ALERT_PERCENTS].reverse().find((threshold) => percent >= threshold) || 0;
}

export function createAiBudget(options: {
  db: Firestore;
  config: Pick<AiRuntimeConfig, 'userMonthlySpendCents' | 'salonMonthlySpendCents' | 'appMonthlySpendCents' | 'inputUsdPerMillion' | 'outputUsdPerMillion'>;
  now?: () => number;
  alert?: (level: number, usedMicros: number, capMicros: number) => void;
}) {
  const now = options.now || Date.now;
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const monthKey = () => new Date(now()).toISOString().slice(0, 7);
  const centsToMicros = (cents: number) => cents * 10_000;
  const alert = options.alert || ((level, usedMicros, capMicros) => {
    console.error(`AI budget alert: global spend reached ${level}% (${usedMicros}/${capMicros} micros)`);
  });

  const refsFor = (actor: AiActor, month: string) => ({
    userRef: options.db.doc(`aiUsage/spend_user_${hash(actor.uid)}_${month}`),
    salonRef: options.db.doc(`aiUsage/spend_salon_${hash(actor.salonId)}_${month}`),
    appRef: options.db.doc(`aiUsage/spend_app_${month}`),
  });

  return {
    estimate: (usage: { inputTokens: number; outputTokens: number }) => estimateCostMicros(usage, options.config),
    async reserve(actor: AiActor, micros: number, signal: AbortSignal): Promise<SpendReservation> {
      if (!Number.isSafeInteger(micros) || micros < 1) throw new AiAccessError(413, 'AI_INPUT_TOO_LARGE', 'This conversation is too long. Start a new chat.');
      signal.throwIfAborted();
      const month = monthKey();
      const { userRef, salonRef, appRef } = refsFor(actor, month);
      let alertLevel = 0;
      let alertUsed = 0;
      const appCap = centsToMicros(options.config.appMonthlySpendCents);
      await options.db.runTransaction(async (transaction) => {
        const [userSnap, salonSnap, appSnap] = await transaction.getAll(userRef, salonRef, appRef);
        signal.throwIfAborted();
        const userUsed = Number(userSnap.data()?.estimatedCostMicros) || 0;
        const salonUsed = Number(salonSnap.data()?.estimatedCostMicros) || 0;
        const appUsed = Number(appSnap.data()?.estimatedCostMicros) || 0;
        if (![userUsed, salonUsed, appUsed].every((value) => Number.isSafeInteger(value) && value >= 0)) throw new Error('Invalid spend counter');
        if (userUsed + micros > centsToMicros(options.config.userMonthlySpendCents)
          || salonUsed + micros > centsToMicros(options.config.salonMonthlySpendCents)
          || appUsed + micros > appCap) {
          throw new AiAccessError(429, 'AI_BUDGET_EXHAUSTED', 'The monthly AI spending limit has been reached. Basic salon questions remain available.', 3600);
        }
        const stamp = {
          month,
          estimatedCostMicros: 0,
          reservedCostMicros: 0,
          inputTokens: 0,
          outputTokens: 0,
          requests: 0,
          unreconciledRequests: 0,
          expiresAt: new Date(Date.parse(`${month}-01T00:00:00Z`) + 40 * 86400000),
        };
        const nextAppUsed = appUsed + micros;
        const previousAlert = Number(appSnap.data()?.alertPercent) || 0;
        alertLevel = globalBudgetAlertPercent(nextAppUsed, appCap);
        alertUsed = nextAppUsed;
        const write = (ref: typeof userRef, snap: typeof userSnap, used: number) => {
          transaction.set(ref, {
            ...stamp,
            ...(snap.data() || {}),
            estimatedCostMicros: used + micros,
            reservedCostMicros: (Number(snap.data()?.reservedCostMicros) || 0) + micros,
            requests: (Number(snap.data()?.requests) || 0) + 1,
            month,
          }, { merge: true });
        };
        write(userRef, userSnap, userUsed);
        write(salonRef, salonSnap, salonUsed);
        transaction.set(appRef, {
          ...stamp,
          ...(appSnap.data() || {}),
          estimatedCostMicros: nextAppUsed,
          reservedCostMicros: (Number(appSnap.data()?.reservedCostMicros) || 0) + micros,
          requests: (Number(appSnap.data()?.requests) || 0) + 1,
          month,
          alertPercent: Math.max(previousAlert, alertLevel),
        }, { merge: true });
        if (alertLevel <= previousAlert) alertLevel = 0;
      }, { maxAttempts: 5 });
      if (alertLevel) alert(alertLevel, alertUsed, appCap);
      signal.throwIfAborted();
      return { month, reservedMicros: micros };
    },
    async record(actor: AiActor, reservation: SpendReservation, usage: { inputTokens: number; outputTokens: number }) {
      const verified = verifiedTokenUsage(usage);
      const { userRef, salonRef, appRef } = refsFor(actor, reservation.month);
      if (!verified) {
        await options.db.runTransaction(async (transaction) => {
          const snapshots = await transaction.getAll(userRef, salonRef, appRef);
          for (const [index, ref] of [userRef, salonRef, appRef].entries()) {
            const data = snapshots[index].data() || {};
            transaction.set(ref, {
              unreconciledRequests: (Number(data.unreconciledRequests) || 0) + 1,
            }, { merge: true });
          }
        }, { maxAttempts: 5 });
        return;
      }
      const actual = estimateCostMicros(verified, options.config);
      await options.db.runTransaction(async (transaction) => {
        const [userSnap, salonSnap, appSnap] = await transaction.getAll(userRef, salonRef, appRef);
        const apply = (snapshot: typeof userSnap) => {
          const data = snapshot.data() || {};
          const reserved = Number(data.reservedCostMicros) || 0;
          const estimated = Number(data.estimatedCostMicros) || 0;
          return {
            reservedCostMicros: Math.max(0, reserved - reservation.reservedMicros),
            estimatedCostMicros: Math.max(0, estimated - reservation.reservedMicros + actual),
            inputTokens: (Number(data.inputTokens) || 0) + verified.inputTokens,
            outputTokens: (Number(data.outputTokens) || 0) + verified.outputTokens,
          };
        };
        transaction.set(userRef, apply(userSnap), { merge: true });
        transaction.set(salonRef, apply(salonSnap), { merge: true });
        transaction.set(appRef, apply(appSnap), { merge: true });
      }, { maxAttempts: 5 });
    },
  };
}

export type AiBudget = ReturnType<typeof createAiBudget>;
