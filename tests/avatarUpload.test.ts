import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_AVATAR_BYTES,
  isValidAvatarUrl,
  storedAvatarFromUpload,
  validateAvatarFile,
} from '../src/lib/avatarUpload';
import { canUploadAvatar } from '../src/server/avatarAuthorization';
import { avatarBytesMatchDeclaredType, detectAvatarContentType } from '../src/server/avatarImage';

test('accepts supported images at or below the upload limit', () => {
  assert.equal(validateAvatarFile({ type: 'image/jpeg', size: 100_000 }), null);
  assert.equal(validateAvatarFile({ type: 'image/png', size: MAX_AVATAR_BYTES }), null);
  assert.equal(validateAvatarFile({ type: 'image/webp', size: 1 }), null);
});

test('rejects unsupported, empty, and oversized files', () => {
  assert.match(validateAvatarFile({ type: 'image/gif', size: 100 }) || '', /JPG, PNG, or WebP/);
  assert.match(validateAvatarFile({ type: 'image/jpeg', size: 0 }) || '', /empty/);
  assert.match(
    validateAvatarFile({ type: 'image/jpeg', size: MAX_AVATAR_BYTES + 1 }) || '',
    /5 MB/
  );
});

test('accepts only empty, private API, or approved public avatar URLs', () => {
  assert.equal(isValidAvatarUrl(''), true);
  assert.equal(isValidAvatarUrl('/api/avatars/user-1'), true);
  assert.equal(isValidAvatarUrl('https://images.unsplash.com/photo-1'), true);
  assert.equal(isValidAvatarUrl('https://example.com/avatar.jpg'), false);
  assert.equal(isValidAvatarUrl('http://example.com/avatar.jpg'), false);
  assert.equal(isValidAvatarUrl('https://attacker.example/api/avatars/user-1'), false);
  assert.equal(isValidAvatarUrl('data:image/jpeg;base64,abc'), false);
  assert.equal(isValidAvatarUrl('not-a-url'), false);
});

test('stores a same-origin private upload URL as the relative avatar path', () => {
  const previous = globalThis.window;
  globalThis.window = { location: { origin: 'https://salon.example' } } as any;
  try {
    assert.equal(storedAvatarFromUpload('/api/avatars/user-1'), '/api/avatars/user-1');
    assert.equal(
      storedAvatarFromUpload('https://salon.example/api/avatars/user-1'),
      '/api/avatars/user-1',
    );
    assert.equal(
      storedAvatarFromUpload('https://salon.example/api/avatars/user-1?v=10'),
      '/api/avatars/user-1',
    );
    assert.equal(
      storedAvatarFromUpload('https://attacker.example/api/avatars/user-1'),
      'https://attacker.example/api/avatars/user-1',
    );
    assert.equal(isValidAvatarUrl(storedAvatarFromUpload('https://salon.example/api/avatars/user-1')), true);
    assert.equal(isValidAvatarUrl(storedAvatarFromUpload('https://attacker.example/api/avatars/user-1')), false);
  } finally {
    globalThis.window = previous;
  }
});

test('allows self avatar uploads only for an active profile', () => {
  assert.equal(canUploadAvatar('user-1', 'user-1', { status: 'active', role: 'customer', salonId: 'salon-a' }, { status: 'active' }), true);
  assert.equal(canUploadAvatar('user-1', 'user-1', undefined, undefined), false);
  assert.equal(canUploadAvatar('user-1', 'user-1', { status: 'disabled', role: 'customer', salonId: 'salon-a' }, undefined), false);
  assert.equal(canUploadAvatar('user-1', 'user-1', { status: 'pending', role: 'stylist', salonId: 'salon-a' }, undefined), false);
});

test('allows active owners to upload for same-salon stylists', () => {
  assert.equal(canUploadAvatar(
    'owner-1',
    'stylist-1',
    { role: 'owner', status: 'active', salonId: 'salon-a' },
    { role: 'stylist', salonId: 'salon-a' }
  ), true);
  assert.equal(canUploadAvatar(
    'owner-1',
    'stylist-1',
    { role: 'owner', status: 'active' },
    { role: 'stylist' }
  ), false);
});

test('rejects unauthorized managed avatar uploads', () => {
  const stylist = { role: 'stylist', salonId: 'salon-a' };
  assert.equal(canUploadAvatar(
    'owner-1',
    'stylist-1',
    { role: 'owner', status: 'disabled', salonId: 'salon-a' },
    stylist
  ), false);
  assert.equal(canUploadAvatar(
    'customer-1',
    'stylist-1',
    { role: 'customer', status: 'active', salonId: 'salon-a' },
    stylist
  ), false);
  assert.equal(canUploadAvatar(
    'owner-1',
    'stylist-1',
    { role: 'owner', status: 'active', salonId: 'salon-b' },
    stylist
  ), false);
});

test('rejects avatar bytes that do not match the declared image type', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const html = Buffer.from('<html><script>alert(1)</script></html>');
  assert.equal(detectAvatarContentType(jpeg), 'image/jpeg');
  assert.equal(avatarBytesMatchDeclaredType(jpeg, 'image/jpeg'), true);
  assert.equal(avatarBytesMatchDeclaredType(html, 'image/jpeg'), false);
});
