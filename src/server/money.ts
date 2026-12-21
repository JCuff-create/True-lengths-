const CENT_EPSILON = 1e-6;
export const MAX_GIFT_CARD_CENTS = 25_000;

export function dollarsToCents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const scaled = value * 100;
  const cents = Math.round(scaled);
  if (Math.abs(scaled - cents) > CENT_EPSILON) return null;
  if (!Number.isSafeInteger(cents)) return null;
  return cents;
}

export function centsToDollars(cents: number): number {
  return cents / 100;
}

export function parsePositiveCents(value: unknown, maximum = MAX_GIFT_CARD_CENTS): number | null {
  const cents = dollarsToCents(value);
  if (cents == null || cents < 1 || cents > maximum) return null;
  return cents;
}

export function parseNonNegativeCents(value: unknown, maximum = MAX_GIFT_CARD_CENTS): number | null {
  const cents = dollarsToCents(value);
  if (cents == null || cents < 0 || cents > maximum) return null;
  return cents;
}
