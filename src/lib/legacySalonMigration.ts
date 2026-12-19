export const SALON_SCOPED_COLLECTIONS = [
  'users',
  'appointments',
  'services',
  'stylists',
  'publicStylists',
  'gallery',
  'inventory',
  'formulas',
  'giftCards',
  'staffInvites',
  'loyaltyRewards',
  'salons',
] as const;

const SALON_ID = /^[A-Za-z0-9_-]{1,128}$/;

export type MigrationRecord = {
  collection: string;
  id: string;
  data: Record<string, unknown>;
};

export type MigrationDecision =
  | { action: 'keep'; salonId: string }
  | { action: 'propose'; salonId: string; reason: string }
  | { action: 'ambiguous'; reason: string };

function explicitSalonId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const salonId = value.trim();
  return SALON_ID.test(salonId) ? salonId : null;
}

function relatedSalon(
  record: MigrationRecord,
  byKey: Map<string, MigrationRecord>
): string | null | 'conflict' {
  const candidates = new Set<string>();
  const lookups: Array<[string, unknown]> = [
    ['users', record.data.customerId],
    ['users', record.data.stylistId],
    ['users', record.data.createdByUid],
    ['users', record.data.uid],
    ['stylists', record.data.stylistId],
    ['services', record.data.serviceId],
  ];
  for (const [collection, rawId] of lookups) {
    if (typeof rawId !== 'string' || !rawId) continue;
    const related = byKey.get(`${collection}/${rawId}`);
    const salonId = explicitSalonId(related?.data.salonId);
    if (salonId) candidates.add(salonId);
  }
  if (record.collection === 'salons' && explicitSalonId(record.id)) candidates.add(record.id);
  if (candidates.size === 1) return [...candidates][0];
  if (candidates.size > 1) return 'conflict';
  return null;
}

export function decideLegacySalon(record: MigrationRecord, byKey: Map<string, MigrationRecord>): MigrationDecision {
  const current = explicitSalonId(record.data.salonId);
  if (current) return { action: 'keep', salonId: current };
  if (record.collection === 'users') {
    return { action: 'ambiguous', reason: 'User profiles without salonId cannot be assigned automatically.' };
  }
  const inferred = relatedSalon(record, byKey);
  if (inferred === 'conflict') {
    return { action: 'ambiguous', reason: 'Related records belong to different salons.' };
  }
  if (typeof inferred === 'string') {
    return { action: 'propose', salonId: inferred, reason: 'All related records share one explicit salonId.' };
  }
  return { action: 'ambiguous', reason: 'No related record has an explicit salonId.' };
}

export function planLegacySalonMigration(records: MigrationRecord[]) {
  const byKey = new Map(records.map((record) => [`${record.collection}/${record.id}`, record]));
  return records.map((record) => ({
    collection: record.collection,
    id: record.id,
    ...decideLegacySalon(record, byKey),
  }));
}
