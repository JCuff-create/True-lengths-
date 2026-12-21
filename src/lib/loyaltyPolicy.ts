export const MAX_LOYALTY_POINTS = 1000000000;
export type LoyaltyTier = 'Gold' | 'Platinum' | 'Diamond';
export function tierForLifetime(points: number): LoyaltyTier {
  return points >= 1000 ? 'Diamond' : points >= 500 ? 'Platinum' : 'Gold';
}
export function loyaltyProgress(lifetime: number) {
  if (lifetime >= 1000) return { nextTier: null, remaining: 0 };
  return { nextTier: lifetime >= 500 ? 'Diamond' : 'Platinum', remaining: (lifetime >= 500 ? 1000 : 500) - lifetime };
}
export function validPoints(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_LOYALTY_POINTS;
}
