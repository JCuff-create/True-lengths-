import { auth } from './firebase';

export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
export const ALLOWED_AVATAR_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

type AvatarFileLike = Pick<File, 'size' | 'type'>;

const PRIVATE_AVATAR = /^\/api\/avatars\/[A-Za-z0-9_-]{1,128}(?:\?v=\d+)?$/;
const UNSPLASH_AVATAR = /^https:\/\/images\.unsplash\.com\/[^\s]+$/;
const PUBLIC_STYLIST_AVATAR =
  /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^/\s]+\/o\/public%2Fstylists%2F[A-Za-z0-9_-]+%2Favatar\?alt=media$/;

export function validateAvatarFile(file: AvatarFileLike): string | null {
  if (!ALLOWED_AVATAR_TYPES.includes(file.type as (typeof ALLOWED_AVATAR_TYPES)[number])) {
    return 'Choose a JPG, PNG, or WebP image.';
  }

  if (file.size <= 0) return 'The selected image is empty.';
  if (file.size > MAX_AVATAR_BYTES) return 'Profile pictures must be 5 MB or smaller.';
  return null;
}

export function isPrivateAvatarReference(value: string): boolean {
  return PRIVATE_AVATAR.test(value);
}

export function isValidAvatarUrl(value: string): boolean {
  if (!value) return true;
  return isPrivateAvatarReference(value) || UNSPLASH_AVATAR.test(value) || PUBLIC_STYLIST_AVATAR.test(value);
}

export function storedAvatarFromUpload(value: unknown): string {
  const avatar = typeof value === 'string' ? value.trim() : '';
  if (!avatar) return '';
  if (isValidAvatarUrl(avatar)) {
    return isPrivateAvatarReference(avatar) ? avatar.split('?')[0] : avatar;
  }

  try {
    const origin = globalThis.window?.location?.origin;
    if (!origin) return avatar;
    const parsed = new URL(avatar, origin);
    if (parsed.origin !== origin || parsed.username || parsed.password || parsed.hash) return avatar;
    if (parsed.search && !/^\?v=\d+$/.test(parsed.search)) return avatar;
    if (/^\/api\/avatars\/[A-Za-z0-9_-]{1,128}$/.test(parsed.pathname)) return parsed.pathname;
  } catch {
    return avatar;
  }
  return avatar;
}

export async function uploadAvatar(uid: string, file: File): Promise<string> {
  const validationError = validateAvatarFile(file);
  if (validationError) throw new Error(validationError);
  if (!uid) throw new Error('Sign in again before uploading a profile picture.');
  if (!auth.currentUser) throw new Error('Sign in again before uploading a profile picture.');

  const token = await auth.currentUser.getIdToken();
  const response = await fetch(`/api/users/${encodeURIComponent(uid)}/avatar`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': file.type,
    },
    body: file,
    redirect: 'error',
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(result.error || 'Profile picture upload failed. Please retry.');
  }
  const avatar = storedAvatarFromUpload(result.avatar);
  if (!avatar || !isValidAvatarUrl(avatar)) {
    throw new Error('The profile picture uploaded, but no valid image URL was returned.');
  }

  return avatar;
}
