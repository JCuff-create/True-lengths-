import assert from 'node:assert/strict';
import test from 'node:test';
import { canReadPrivateAvatar, privateAvatarApiUrl, privateAvatarPath, publicStylistAvatarPath } from '../src/server/avatarAccess';
import { isValidAvatarUrl, storedAvatarFromUpload } from '../src/lib/avatarUpload';

test('private avatar paths stay off the public stylist prefix', () => {
  assert.equal(privateAvatarPath('user-1'), 'users/user-1/avatar');
  assert.equal(publicStylistAvatarPath('stylist-1'), 'public/stylists/stylist-1/avatar');
});

test('uploaded private avatar URLs stay relative and acceptable to profile saves', () => {
  const previous = globalThis.window;
  globalThis.window = { location: { origin: 'https://salon.example' } } as any;
  try {
    const uploaded = privateAvatarApiUrl(undefined, 'user-1', { APP_URL: 'https://salon.example' });
    assert.equal(uploaded, '/api/avatars/user-1');
    assert.equal(isValidAvatarUrl(uploaded), true);
    assert.equal(storedAvatarFromUpload('https://salon.example/api/avatars/user-1'), '/api/avatars/user-1');
    assert.equal(isValidAvatarUrl(storedAvatarFromUpload('https://salon.example/api/avatars/user-1')), true);
    assert.equal(isValidAvatarUrl('https://salon.example/api/avatars/user-1'), false);
  } finally {
    globalThis.window = previous;
  }
});

test('private avatars require an active same-salon owner or stylist, or the account holder', () => {
  const customer = { uid: 'cust-a', role: 'customer', status: 'active', salonId: 'salon-a' };
  const otherCustomer = { uid: 'cust-b', role: 'customer', salonId: 'salon-a' };
  const stylist = { uid: 'sty-a', role: 'stylist', status: 'active', salonId: 'salon-a' };
  const ownerB = { uid: 'own-b', role: 'owner', status: 'active', salonId: 'salon-b' };
  const disabledOwner = { uid: 'own-a', role: 'owner', status: 'disabled', salonId: 'salon-a' };

  assert.equal(canReadPrivateAvatar(customer, { uid: 'cust-a', salonId: 'salon-a' }), true);
  assert.equal(canReadPrivateAvatar(customer, otherCustomer), false);
  assert.equal(canReadPrivateAvatar(stylist, { uid: 'cust-a', salonId: 'salon-a' }), true);
  assert.equal(canReadPrivateAvatar(ownerB, { uid: 'cust-a', salonId: 'salon-a' }), false);
  assert.equal(canReadPrivateAvatar(disabledOwner, { uid: 'cust-a', salonId: 'salon-a' }), false);
  assert.equal(canReadPrivateAvatar(null, { uid: 'cust-a', salonId: 'salon-a' }), false);
});
