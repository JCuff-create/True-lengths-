import assert from 'node:assert/strict';
import test from 'node:test';
import { canReadPrivateAvatar, privateAvatarPath, publicStylistAvatarPath } from '../src/server/avatarAccess';

test('private avatar paths stay off the public stylist prefix', () => {
  assert.equal(privateAvatarPath('user-1'), 'users/user-1/avatar');
  assert.equal(publicStylistAvatarPath('stylist-1'), 'public/stylists/stylist-1/avatar');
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
