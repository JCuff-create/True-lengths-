import assert from 'node:assert/strict';
import test from 'node:test';
import { publicStylistResponse, toPublicStylist } from '../src/lib/publicStylist';
import { signGiftCardWebhook, verifyGiftCardWebhook } from '../src/server/giftCards';

test('public stylist responses omit commission and other confidential fields', () => {
  const published = publicStylistResponse({
    name: 'Amina',
    roleTitle: 'Master Stylist',
    bio: 'Silk press specialist',
    avatar: 'https://example.com/a.jpg',
    rating: 5,
    totalReviews: 12,
    specialties: ['Silk Press'],
    active: true,
    salonId: 'salon-a',
    commissionRate: 0.55,
    email: 'amina@example.com',
    phone: '555-0100',
    notes: 'Internal note',
  }, 'stylist-a');
  assert.equal(published.commissionRate, undefined);
  assert.equal(published.email, undefined);
  assert.equal(published.phone, undefined);
  assert.equal(published.notes, undefined);
  assert.equal(published.name, 'Amina');
  assert.equal(published.salonId, 'salon-a');
  assert.deepEqual(
    Object.keys(toPublicStylist({
      id: 'stylist-a',
      name: 'Amina',
      salonId: 'salon-a',
      commissionRate: 0.4,
    } as any)).includes('commissionRate'),
    false
  );
});

test('gift card webhook signatures reject tampering and missing secrets', () => {
  const secret = 'test-gift-card-secret';
  const body = JSON.stringify({ checkoutId: 'chk1', status: 'paid' });
  const signature = signGiftCardWebhook(secret, body);
  assert.equal(verifyGiftCardWebhook(secret, body, signature), true);
  assert.equal(verifyGiftCardWebhook(secret, body + 'x', signature), false);
  assert.equal(verifyGiftCardWebhook(secret, body, '00'.repeat(32)), false);
  assert.equal(verifyGiftCardWebhook('', body, signature), false);
});
