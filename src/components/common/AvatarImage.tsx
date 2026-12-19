import React, { useEffect, useState } from 'react';
import { auth } from '../../lib/firebase';

export function isPrivateAvatarUrl(src: string) {
  try {
    const url = new URL(src, window.location.origin);
    return url.pathname.startsWith('/api/avatars/');
  } catch {
    return src.startsWith('/api/avatars/');
  }
}

export const AvatarImage: React.FC<{
  src?: string;
  alt: string;
  className?: string;
}> = ({ src, alt, className }) => {
  const [resolved, setResolved] = useState(src && !isPrivateAvatarUrl(src) ? src : '');

  useEffect(() => {
    let objectUrl = '';
    let cancelled = false;
    if (!src) {
      setResolved('');
      return;
    }
    if (!isPrivateAvatarUrl(src)) {
      setResolved(src);
      return;
    }
    (async () => {
      try {
        const token = auth.currentUser ? await auth.currentUser.getIdToken() : '';
        const response = await fetch(src, {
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
