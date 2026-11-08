import type { UserProfile } from '../types';

export type PersonalProfile = Pick<UserProfile, 'name' | 'phone' | 'avatar' | 'hairType' | 'notes'>;
export function personalProfilePatch(input: Partial<UserProfile>): Partial<PersonalProfile> {
  const output: Record<string, string> = {};
  const fields = { name: 120, phone: 40, avatar: 2048, hairType: 100, notes: 2000 } as const;
  for (const [field, max] of Object.entries(fields)) {
    const value = input[field as keyof PersonalProfile];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > max || (field === 'name' && !value.trim())) {
      throw new Error(`Enter a valid ${field} (up to ${max} characters).`);
    }
    if (field === 'avatar' && value) {
      try { const url = new URL(value); if (!['http:', 'https:'].includes(url.protocol) || /\s/.test(value)) throw new Error(); }
      catch { throw new Error('Choose a valid http:// or https:// profile photo URL.'); }
    }
    output[field] = value.trim();
  }
  return output;
}
