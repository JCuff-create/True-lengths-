type AccountRecord = {
  role?: unknown;
  status?: unknown;
  salonId?: unknown;
} | undefined;

const SALON_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function explicitSalonId(account: AccountRecord): string | null {
  if (typeof account?.salonId !== 'string') return null;
  const salonId = account.salonId.trim();
  return SALON_ID_PATTERN.test(salonId) ? salonId : null;
}

export function canUploadAvatar(
  actorUid: string,
  targetUid: string,
  actor: AccountRecord,
  target: AccountRecord
): boolean {
  if (!actorUid || !targetUid) return false;
  if (actor?.status !== 'active') return false;
  if (actorUid === targetUid) return true;

  const actorSalon = explicitSalonId(actor);
  const targetSalon = explicitSalonId(target);
  return actor?.role === 'owner'
    && target?.role === 'stylist'
    && Boolean(actorSalon)
    && actorSalon === targetSalon;
}
