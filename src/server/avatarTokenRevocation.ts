export const PRIVATE_AVATAR_OBJECTS = [
  'users/CM8kSu4kx4gExeq4okxEkjw2Imp2/avatar',
  'users/Lu3g1RSSGkWJFEc1RqFCULYNoGS2/avatar',
  'users/UsVJQFJD8Se7Bvzf7XQyXOmHqG42/avatar',
] as const;

export type AvatarTokenPlan = {
  name: string;
  action: 'missing' | 'keep' | 'revoke';
  reason: string;
};

/** Plans download-token removal. This function does not read or write Storage. */
export function planAvatarTokenRevocation(objects: Array<{ name: string; hasDownloadToken: boolean }>): AvatarTokenPlan[] {
  return PRIVATE_AVATAR_OBJECTS.map((name) => {
    const object = objects.find((item) => item.name === name);
    if (!object) {
      return { name, action: 'missing', reason: 'Private avatar object was not found.' };
    }
    if (!object.hasDownloadToken) {
      return { name, action: 'keep', reason: 'Download token is already absent.' };
    }
    return {
      name,
      action: 'revoke',
      reason: 'Remove the download token only after an authorized private read succeeds and the owner approves the Storage change.',
    };
  });
}
