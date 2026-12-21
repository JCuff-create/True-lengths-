import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createEnrollmentHandlers } from '../src/server/enrollment.ts';
import { createGiftCardHandlers, signGiftCardWebhook } from '../src/server/giftCards.ts';
import { createPublicStylistHandler } from '../src/server/publicStylists.ts';

const WEBHOOK_SECRET = 'emulator-test-gift-card-secret';

export async function runCommercialSecurityChecks(testEnv, check) {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Commercial security tests require the Firestore emulator');
  const admin = initializeApp({ projectId: testEnv.projectId }, `commercial-${randomUUID()}`);
  const db = getFirestore(admin);

  const profiles = {
    'salon-a-owner': { role: 'owner', status: 'active', salonId: 'salon-a', name: 'Owner A', email: 'ownera@example.com' },
    'salon-b-owner': { role: 'owner', status: 'active', salonId: 'salon-b', name: 'Owner B', email: 'ownerb@example.com' },
    'salon-a-customer': { role: 'customer', status: 'active', salonId: 'salon-a', name: 'Customer A', email: 'customera@example.com' },
    'salon-b-customer': { role: 'customer', status: 'active', salonId: 'salon-b', name: 'Customer B', email: 'customerb@example.com' },
    'salon-a-stylist': { role: 'stylist', status: 'active', salonId: 'salon-a', name: 'Stylist A', email: 'stylista@example.com' },
    'legacy-customer': { role: 'customer', status: 'active', salonId: 'truelengths-main', name: 'Existing Customer', email: 'legacy@example.com' },
  };
  for (const [uid, profile] of Object.entries(profiles)) {
    await db.doc(`users/${uid}`).set({ ...profile, uid, id: uid });
  }
  await db.doc('salons/salon-a').set({ id: 'salon-a', name: 'Salon A' });
  await db.doc('salons/salon-b').set({ id: 'salon-b', name: 'Salon B' });
  await db.doc('stylists/salon-a-stylist').set({
    id: 'salon-a-stylist',
    name: 'Stylist A',
    roleTitle: 'Stylist',
    bio: 'Cuts',
    avatar: '',
    rating: 5,
    totalReviews: 1,
    specialties: [],
    commissionRate: 0.62,
    email: 'stylista@example.com',
    salonId: 'salon-a',
    active: true,
  });
  await db.doc('stylists/salon-b-stylist').set({
    id: 'salon-b-stylist',
    name: 'Stylist B',
    roleTitle: 'Stylist',
    commissionRate: 0.4,
    email: 'stylistb@example.com',
    avatar: 'https://firebasestorage.googleapis.com/v0/b/bucket/o/users%2Fsalon-b-stylist%2Favatar?alt=media&token=private-b',
    salonId: 'salon-b',
    active: true,
  });
  await db.doc('publicStylists/salon-a-stylist').set({
    id: 'salon-a-stylist',
    name: 'Stylist A',
    roleTitle: 'Stylist',
    bio: 'Cuts',
    avatar: 'https://firebasestorage.googleapis.com/v0/b/bucket/o/users%2Fsalon-a-stylist%2Favatar?alt=media&token=private-a',
    commissionRate: 0.99,
    email: 'leak-a@example.com',
    phone: '555-0199',
    notes: 'private note',
    salonId: 'salon-a',
    active: true,
  });
  await db.doc('publicStylists/salon-b-stylist').set({
    id: 'salon-b-stylist',
    name: 'Stylist B',
    avatar: 'https://images.unsplash.com/photo-public-stylist',
    salonId: 'salon-b',
    active: true,
  });
  await db.doc('publicStylists/inactive-a').set({
    id: 'inactive-a',
    name: 'Inactive A',
    salonId: 'salon-a',
    active: false,
  });
  await db.doc('stylists/private-only').set({
    id: 'private-only',
    name: 'Private Only',
    commissionRate: 0.77,
    email: 'private-only@example.com',
    avatar: 'https://firebasestorage.googleapis.com/v0/b/bucket/o/users%2Fprivate-only%2Favatar?alt=media&token=private-only',
    salonId: 'salon-a',
    active: true,
  });
  const futureExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  await db.doc('salonEnrollmentLinks/BK-SALONA1').set({
    linkId: 'BK-SALONA1',
    salonId: 'salon-a',
    type: 'booking',
    status: 'active',
    expiresAt: futureExpiry,
  });
  await db.doc('salonEnrollmentLinks/BK-SALONB1').set({
    linkId: 'BK-SALONB1',
    salonId: 'salon-b',
    type: 'booking',
    status: 'active',
    expiresAt: futureExpiry,
  });
  await db.doc('salonEnrollmentLinks/CI-SALONA1').set({
    linkId: 'CI-SALONA1',
    salonId: 'salon-a',
    type: 'invite',
    email: 'invitee-a@example.com',
    status: 'active',
    expiresAt: futureExpiry,
  });

  const tokens = {
    ...Object.fromEntries(Object.keys(profiles).map((uid) => [uid, { uid, email: profiles[uid].email, email_verified: true }])),
    'new-a': { uid: 'new-a', email: 'newa@example.com', email_verified: true },
    'new-b': { uid: 'new-b', email: 'newb@example.com', email_verified: true },
    'invitee-a': { uid: 'invitee-a', email: 'invitee-a@example.com', email_verified: true },
    'wrong-invitee': { uid: 'wrong-invitee', email: 'other@example.com', email_verified: true },
    'legacy-customer': { uid: 'legacy-customer', email: 'legacy@example.com', email_verified: true },
  };
  const verifyToken = async (token) => {
    if (!tokens[token]) throw new Error('Rejected fixture token');
    return tokens[token];
  };

  const app = express();
  app.use(express.json({
    verify: (req, _res, buf) => { req.rawBody = buf; },
  }));
  const enrollment = createEnrollmentHandlers({ db, verifyToken });
  const giftCards = createGiftCardHandlers({
    db,
    verifyToken,
    webhookSecret: WEBHOOK_SECRET,
    allowEmulatorPay: true,
    purchaseEnabled: true,
  });
  app.post('/booking-links', enrollment.createBookingLink);
  app.post('/customer-invites', enrollment.createCustomerInvite);
  app.get('/links/:linkId', enrollment.readBookingLink);
  app.post('/enroll', enrollment.registerCustomer);
  app.get('/public-stylists', createPublicStylistHandler(db));
  app.post('/checkout', giftCards.checkout);
  app.post('/webhook', giftCards.webhook);
  app.post('/emulator-pay', giftCards.emulatorPay);
  app.post('/promotional', giftCards.promotional);

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (path, { method = 'POST', uid, body, headers } = {}) => fetch(base + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(uid ? { Authorization: `Bearer ${uid}` } : {}),
      ...headers,
    },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });

  try {
    await check('two salons enroll customers only through their own booking links', async () => {
      const enrolledA = await request('/enroll', { uid: 'new-a', body: { enrollmentCode: 'BK-SALONA1', name: 'New A' } });
      const enrolledB = await request('/enroll', { uid: 'new-b', body: { enrollmentCode: 'BK-SALONB1', name: 'New B' } });
      assert.equal(enrolledA.status, 200);
      assert.equal(enrolledB.status, 200);
      assert.equal((await enrolledA.json()).salonId, 'salon-a');
      assert.equal((await enrolledB.json()).salonId, 'salon-b');
      assert.equal((await db.doc('users/new-a').get()).data().salonId, 'salon-a');
      assert.equal((await db.doc('users/new-b').get()).data().salonId, 'salon-b');
    });

    await check('enrollment rejects forged salon membership and missing links', async () => {
      await db.doc('users/forged-a').delete().catch(() => undefined);
      tokens['forged-a'] = { uid: 'forged-a', email: 'forged@example.com', email_verified: true };
      const forged = await request('/enroll', {
        uid: 'forged-a',
        body: { enrollmentCode: 'BK-SALONA1', name: 'Forged', salonId: 'salon-b' },
      });
      assert.equal(forged.status, 400);
      assert.equal((await db.doc('users/forged-a').get()).exists, false);
      const missing = await request('/enroll', { uid: 'forged-a', body: { enrollmentCode: 'BK-UNKNOWN', name: 'Forged' } });
      assert.equal(missing.status, 404);
    });

    await check('existing customer accounts keep their salon membership', async () => {
      const preserved = await request('/enroll', {
        uid: 'legacy-customer',
        body: { enrollmentCode: 'BK-SALONB1', name: 'Existing Customer' },
      });
      assert.equal(preserved.status, 200);
      const payload = await preserved.json();
      assert.equal(payload.preserved, true);
      assert.equal(payload.salonId, 'truelengths-main');
      assert.equal((await db.doc('users/legacy-customer').get()).data().salonId, 'truelengths-main');
    });

    await check('customer invitations cannot be used by a different email or another salon owner', async () => {
      const mismatch = await request('/enroll', {
        uid: 'wrong-invitee',
        body: { enrollmentCode: 'CI-SALONA1', name: 'Wrong Invitee' },
      });
      assert.equal(mismatch.status, 403);
      const otherOwner = await request('/customer-invites', {
        uid: 'salon-b-owner',
        body: { email: 'invitee-a@example.com', salonId: 'salon-a' },
      });
      assert.equal(otherOwner.status, 400);
      const created = await request('/booking-links', { uid: 'salon-a-owner' });
      assert.equal(created.status, 200);
      const link = await created.json();
      assert.equal(link.salonId, 'salon-a');
      const stylistLink = await request('/booking-links', { uid: 'salon-a-stylist' });
      assert.equal(stylistLink.status, 403);
    });

    await check('public stylist API allowlists fields for each salon', async () => {
      const salonA = await request('/public-stylists?salonId=salon-a', { method: 'GET' });
      const salonB = await request('/public-stylists?salonId=salon-b', { method: 'GET' });
      assert.equal(salonA.status, 200);
      assert.equal(salonB.status, 200);
      const a = await salonA.json();
      const b = await salonB.json();
      assert.equal(a.stylists.length, 1);
      assert.equal(b.stylists.length, 1);
      assert.equal(a.stylists[0].commissionRate, undefined);
      assert.equal(a.stylists[0].email, undefined);
      assert.equal(a.stylists[0].phone, undefined);
      assert.equal(a.stylists[0].notes, undefined);
      assert.equal(a.stylists[0].avatar, '');
      assert.equal(JSON.stringify(a).includes('token='), false);
      assert.equal(JSON.stringify(a).includes('private-only'), false);
      assert.equal(a.stylists.some((stylist) => stylist.name === 'Private Only' || stylist.name === 'Inactive A'), false);
      assert.equal(a.stylists[0].name, 'Stylist A');
      assert.equal(b.stylists[0].name, 'Stylist B');
      assert.equal(b.stylists[0].avatar, 'https://images.unsplash.com/photo-public-stylist');
      assert.equal((await db.doc('stylists/salon-a-stylist').get()).data().commissionRate, 0.62);
    });

    await check('gift cards issue only after verified payment for the matching salon and amount', async () => {
      const checkoutResponse = await request('/checkout', {
        uid: 'salon-a-customer',
        body: { amount: 100, recipientName: 'Gift A', currency: 'USD' },
      });
      assert.equal(checkoutResponse.status, 200);
      const checkout = await checkoutResponse.json();
      assert.equal(checkout.salonId, 'salon-a');
      const unpaidCards = await db.collection('giftCards').where('paymentId', '==', checkout.checkoutId).get();
      assert.equal(unpaidCards.size, 0);

      const forged = await request('/webhook', {
        body: {
          checkoutId: checkout.checkoutId,
          transactionId: 'txn-forged',
          amount: 100,
          currency: 'USD',
          salonId: 'salon-a',
          status: 'paid',
        },
        headers: { 'x-giftcard-signature': 'ab'.repeat(32) },
      });
      assert.equal(forged.status, 401);

      const mismatch = {
        checkoutId: checkout.checkoutId,
        transactionId: 'txn-mismatch',
        amount: 250,
        currency: 'USD',
        salonId: 'salon-a',
        status: 'paid',
      };
      const mismatchRaw = JSON.stringify(mismatch);
      const mismatchResponse = await fetch(base + '/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-giftcard-signature': signGiftCardWebhook(WEBHOOK_SECRET, mismatchRaw),
        },
        body: mismatchRaw,
      });
      assert.equal(mismatchResponse.status, 409);

      const paid = {
        checkoutId: checkout.checkoutId,
        transactionId: 'txn-salon-a-1',
        amount: 100,
        currency: 'USD',
        salonId: 'salon-a',
        status: 'paid',
      };
      const paidRaw = JSON.stringify(paid);
      const paidResponse = await fetch(base + '/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-giftcard-signature': signGiftCardWebhook(WEBHOOK_SECRET, paidRaw),
        },
        body: paidRaw,
      });
      assert.equal(paidResponse.status, 200);
      const issued = await paidResponse.json();
      const card = (await db.doc(`giftCards/${issued.cardId}`).get()).data();
      assert.equal(card.salonId, 'salon-a');
      assert.equal(card.currentBalance, 100);
      assert.equal(card.createdByUid, 'salon-a-customer');

      const replay = await fetch(base + '/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-giftcard-signature': signGiftCardWebhook(WEBHOOK_SECRET, paidRaw),
        },
        body: paidRaw,
      });
      assert.equal(replay.status, 200);
      assert.equal((await replay.json()).replayed, true);
      const duplicates = await db.collection('giftCards').where('transactionId', '==', 'txn-salon-a-1').get();
      assert.equal(duplicates.size, 1);

      const otherSalon = {
        checkoutId: checkout.checkoutId,
        transactionId: 'txn-other-salon',
        amount: 100,
        currency: 'USD',
        salonId: 'salon-b',
        status: 'paid',
      };
      const otherRaw = JSON.stringify(otherSalon);
      const otherResponse = await fetch(base + '/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-giftcard-signature': signGiftCardWebhook(WEBHOOK_SECRET, otherRaw),
        },
        body: otherRaw,
      });
      assert.equal(otherResponse.status, 409);
    });

    await check('production gift card checkout stays disabled without a processor', async () => {
      const frozen = createGiftCardHandlers({
        db,
        verifyToken,
        webhookSecret: WEBHOOK_SECRET,
        allowEmulatorPay: false,
        purchaseEnabled: false,
      });
      const frozenApp = express();
      frozenApp.use(express.json());
      frozenApp.get('/availability', frozen.availability);
      frozenApp.post('/checkout', frozen.checkout);
      const frozenServer = frozenApp.listen(0, '127.0.0.1');
      await new Promise((resolve) => frozenServer.once('listening', resolve));
      const frozenBase = `http://127.0.0.1:${frozenServer.address().port}`;
      try {
        const availability = await fetch(`${frozenBase}/availability`).then((response) => response.json());
        assert.equal(availability.purchaseEnabled, false);
        const checkoutResponse = await fetch(`${frozenBase}/checkout`, {
          method: 'POST',
          headers: { Authorization: 'Bearer salon-a-customer', 'Content-Type': 'application/json' },
          body: JSON.stringify({ amount: 100, recipientName: 'Blocked', currency: 'USD' }),
        });
        assert.equal(checkoutResponse.status, 503);
        const pending = await db.collection('giftCardPayments').where('recipientName', '==', 'Blocked').get();
        assert.equal(pending.size, 0);
      } finally {
        frozenServer.close();
      }
    });

    await check('promotional gift cards require an owner and write an audit record', async () => {
      const customerPromo = await request('/promotional', {
        uid: 'salon-a-customer',
        body: { amount: 50, recipientName: 'Promo', reason: 'Unauthorized' },
      });
      assert.equal(customerPromo.status, 403);
      const otherOwner = await request('/promotional', {
        uid: 'salon-b-owner',
        body: { amount: 50, recipientName: 'Promo', reason: 'Cross salon', salonId: 'salon-a' },
      });
      assert.equal(otherOwner.status, 403);
      const issued = await request('/promotional', {
        uid: 'salon-a-owner',
        body: { amount: 50, recipientName: 'Promo Guest', reason: 'Owner goodwill' },
      });
      assert.equal(issued.status, 200);
      const payload = await issued.json();
      const card = (await db.doc(`giftCards/${payload.cardId}`).get()).data();
      assert.equal(card.source, 'promotional');
      assert.equal(card.salonId, 'salon-a');
      const audits = await db.collection('giftCardAudit').where('cardId', '==', payload.cardId).get();
      assert.equal(audits.size, 1);
      assert.equal(audits.docs[0].data().actorUid, 'salon-a-owner');
    });
  } finally {
    server.close();
    await deleteApp(admin);
  }
}
