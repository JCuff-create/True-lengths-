import React, { useEffect, useState } from 'react';
import { auth } from '../../lib/firebase';
import { isValidAvatarUrl } from '../../lib/avatarUpload';

const PRIVATE_PATH = /^\/api\/avatars\/([A-Za-z0-9_-]{1,128})$/;

export function authenticatedAvatarRequest(src: string): { url: string; attachToken: true } | null {
  if (!src) return null;
  try {
    const origin = globalThis.window?.location?.origin;
    const parsed = origin ? new URL(src, origin) : null;
    if (src.startsWith('/api/avatars/')) {
      const path = src.split('?')[0];
      const match = path.match(PRIVATE_PATH);
      return match ? { url: `/api/avatars/${match[1]}`, attachToken: true } : null;
    }
    if (!parsed || !origin || parsed.origin !== origin) return null;
    if (parsed.hash) return null;
    const match = parsed.pathname.match(PRIVATE_PATH);
    if (!match) return null;
    if (parsed.search && !/^\?v=\d+$/.test(parsed.search)) return null;
    return { url: `/api/avatars/${match[1]}`, attachToken: true };
  } catch {
    return null;
  }
}

export function isPrivateAvatarUrl(src: string) {
  return authenticatedAvatarRequest(src) !== null;
}

export const AvatarImage: React.FC<{
  src?: string;
  alt: string;
  className?: string;
}> = ({ src, alt, className }) => {
  const request = src ? authenticatedAvatarRequest(src) : null;
  const [resolved, setResolved] = useState(src && !request && isValidAvatarUrl(src) ? src : '');

  useEffect(() => {
    let objectUrl = '';
    let cancelled = false;
    if (!src) {
      setResolved('');
      return;
    }
    const privateRequest = authenticatedAvatarRequest(src);
    if (!privateRequest) {
      setResolved(isValidAvatarUrl(src) ? src : '');
      return;
    }
    (async () => {
      try {
        const token = auth.currentUser ? await auth.currentUser.getIdToken() : '';
        const response = await fetch(privateRequest.url, {
          redirect: 'error',
          credentials: 'same-origin',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!response.ok) throw new Error('unavailable');
        const blob = await response.blob();
        objectUrl = URL.createObjectURL(blob);
        if (!cancelled) setResolved(objectUrl);
      } catch {
        if (!cancelled) setResolved('');
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [src]);

  if (!resolved) return null;
  return <img src={resolved} alt={alt} className={className} />;
};
