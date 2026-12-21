import type { Stylist } from '../types';

export const PUBLIC_STYLIST_FIELDS = [
  'id',
  'name',
  'roleTitle',
  'bio',
  'avatar',
  'rating',
  'totalReviews',
  'specialties',
  'active',
  'weeklyAvailability',
  'salonId',
  'updatedAt',
] as const;

export type PublicStylist = Pick<Stylist, 'id' | 'name' | 'roleTitle' | 'bio' | 'avatar' | 'rating' | 'totalReviews' | 'specialties' | 'active' | 'weeklyAvailability'> & {
  salonId: string;
};

export function toPublicStylist(stylist: Partial<Stylist> & { id: string; salonId: string }): PublicStylist {
  return {
    id: stylist.id,
    name: String(stylist.name || ''),
    roleTitle: String(stylist.roleTitle || 'Stylist'),
    bio: String(stylist.bio || ''),
    avatar: String(stylist.avatar || ''),
    rating: typeof stylist.rating === 'number' ? stylist.rating : 0,
    totalReviews: typeof stylist.totalReviews === 'number' ? stylist.totalReviews : 0,
    specialties: Array.isArray(stylist.specialties) ? stylist.specialties.filter((item) => typeof item === 'string') : [],
    active: stylist.active !== false,
    weeklyAvailability: stylist.weeklyAvailability,
    salonId: stylist.salonId,
  };
}

export function publicStylistResponse(data: Record<string, unknown>, id: string): Record<string, unknown> {
  const salonId = typeof data.salonId === 'string' ? data.salonId : '';
  const stylist = toPublicStylist({ ...(data as Partial<Stylist>), id, salonId });
  return Object.fromEntries(
    Object.entries(stylist).filter(([key, value]) => PUBLIC_STYLIST_FIELDS.includes(key as typeof PUBLIC_STYLIST_FIELDS[number]) && value !== undefined)
  );
}
