import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createAppointmentHandlers } from '../src/server/appointments.ts';
import { createGiftCardHandlers } from '../src/server/giftCards.ts';
import { createEnrollmentHandlers } from '../src/server/enrollment.ts';

export async function runIndependentRemediationChecks(testEnv, check) {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Independent remediation persistence tests require the Firestore emulator');
  const admin = initializeApp({ projectId: testEnv.projectId }, `remediation-${randomUUID()}`);
  const db = getFirestore(admin);

  const profiles = {
    'rm-owner': { role: 'owner', status: 'active', salonId: 'salon-a', name: 'Owner A', email: 'owner-a@example.com' },
    'rm-stylist': { role: 'stylist', status: 'active', salonId: 'salon-a', name: 'Stylist A', email: 'stylist-a@example.com' },
    'rm-inactive': { role: 'stylist', status: 'active', salonId: 'salon-a', name: 'Inactive A', email: 'inactive-a@example.com' },
    'rm-customer': { role: 'customer', status: 'active', salonId: 'salon-a', name: 'Customer A', email: 'customer-a@example.com' },
    'rm-foreign-stylist': { role: 'stylist', status: 'active', salonId: 'salon-b', name: 'Stylist B', email: 'stylist-b@example.com' },
    'rm-legacy': { role: 'customer', status: 'active', name: 'Legacy', email: 'legacy@example.com' },
  };
  for (const [uid, profile] of Object.entries(profiles)) {
    await db.doc(`users/${uid}`).set({ ...profile, uid, id: uid });
  }
  await db.doc('stylists/rm-stylist').set({
    id: 'rm-stylist', name: 'Stylist A', salonId: 'salon-a', active: true, specialties: ['Silk Press'],
    weeklyAvailability: { monday: { enabled: true, start: '09:00', end: '17:00' } },
  });
  await db.doc('stylists/rm-inactive').set({ id: 'rm-inactive', name: 'Inactive A', salonId: 'salon-a', active: false });
  await db.doc('stylists/rm-foreign-stylist').set({ id: 'rm-foreign-stylist', name: 'Stylist B', salonId: 'salon-b', active: true });
  await db.doc('publicStylists/rm-stylist').set({ id: 'rm-stylist', salonId: 'salon-a', active: true, name: 'Stylist A' });
  await db.doc('services/rm-service').set({ id: 'rm-service', name: 'Silk Press', category: 'Silk Press', price: 75, durationMinutes: 60, salonId: 'salon-a' });
  await db.doc('services/rm-color').set({ id: 'rm-color', name: 'Color', category: 'Color', price: 120, durationMinutes: 90, salonId: 'salon-a' });
  await db.doc('giftCards/rm-card').set({
    id: 'rm-card', code: 'TL-REDEEM0001', salonId: 'salon-a', createdByUid: 'rm-customer',
    initialBalance: 100, currentBalance: 100, status: 'active',
  });
  await db.doc('salonEnrollmentLinks/CI-REMEDIATE').set({
    linkId: 'CI-REMEDIATE', salonId: 'salon-a', type: 'invite', email: 'invitee@example.com', status: 'active',
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
  });

  const tokens = {
    'rm-owner': { uid: 'rm-owner', email: 'owner-a@example.com', email_verified: true },
    'rm-stylist': { uid: 'rm-stylist', email: 'stylist-a@example.com', email_verified: true },
    'rm-customer': { uid: 'rm-customer', email: 'customer-a@example.com', email_verified: true },
    'rm-legacy': { uid: 'rm-legacy', email: 'legacy@example.com', email_verified: true },
    'rm-invitee': { uid: 'rm-invitee', email: 'invitee@example.com', email_verified: true },
    'rm-unverified': { uid: 'rm-unverified', email: 'invitee@example.com', email_verified: false },
  };

  const app = express();
  app.use(express.json());
  const verifyToken = async (token) => {
    if (!tokens[token]) throw new Error('Rejected fixture token');
    return tokens[token];
  };
  const appointments = createAppointmentHandlers({ db, verifyToken });
  const giftCards = createGiftCardHandlers({ db, verifyToken, purchaseEnabled: false, allowEmulatorPay: false });
  const enrollment = createEnrollmentHandlers({ db, verifyToken });
  app.post('/book', appointments.book);
  app.post('/redeem', giftCards.redeem);
  app.post('/adjust', giftCards.adjust);
  app.post('/enroll', enrollment.registerCustomer);

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (path, { uid, body } = {}) => fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(uid ? { Authorization: `Bearer ${uid}` } : {}) },
    body: JSON.stringify(body || {}),
  });

  const booking = {
    serviceId: 'rm-service',
    stylistId: 'rm-stylist',
    date: '2026-12-21',
    time: '10:00 AM',
    notes: '',
  };

  try {
    await check('IA-03 server booking rejects a foreign-salon stylist', async () => {
      const response = await request('/book', { uid: 'rm-customer', body: { ...booking, stylistId: 'rm-foreign-stylist' } });
      assert.equal(response.status, 403);
    });
    await check('IA-03 server booking rejects an inactive stylist', async () => {
      const response = await request('/book', { uid: 'rm-customer', body: { ...booking, stylistId: 'rm-inactive' } });
      assert.equal(response.status, 409);
    });
    await check('IA-03 server booking rejects a service the stylist does not offer', async () => {
      const response = await request('/book', { uid: 'rm-customer', body: { ...booking, serviceId: 'rm-color' } });
      assert.equal(response.status, 409);
    });
    await check('IA-03 server booking rejects a time outside stylist hours', async () => {
      const response = await request('/book', { uid: 'rm-customer', body: { ...booking, time: '08:00 AM' } });
      assert.equal(response.status, 409);
    });
    await check('IA-03 server booking accepts an eligible same-salon slot and blocks a double book', async () => {
      const first = await request('/book', { uid: 'rm-customer', body: booking });
      assert.equal(first.status, 200);
      const second = await request('/book', { uid: 'rm-customer', body: booking });
      assert.equal(second.status, 409);
    });
    await check('IA-06 server booking rejects a customer without salon membership', async () => {
      const response = await request('/book', { uid: 'rm-legacy', body: booking });
      assert.equal(response.status, 403);
    });
    await check('IA-04 redemption writes an immutable ledger row and reduces the balance atomically', async () => {
      const response = await request('/redeem', { uid: 'rm-stylist', body: { cardId: 'rm-card', amount: 40, idempotencyKey: 'rm-redeem-40' } });
      assert.equal(response.status, 200);
      const payload = await response.json();
      const card = (await db.doc('giftCards/rm-card').get()).data();
      const redemption = (await db.doc(`giftCardRedemptions/${payload.redemptionId}`).get()).data();
      assert.equal(card.currentBalance, 60);
      assert.equal(redemption.previousBalance, 100);
      assert.equal(redemption.nextBalance, 60);
      assert.equal(redemption.amount, 40);
    });
    await check('IA-04 owners cannot restore a spent balance without an audited adjustment', async () => {
      const denied = await request('/adjust', { uid: 'rm-stylist', body: { cardId: 'rm-card', currentBalance: 100, reason: 'restore' } });
      assert.equal(denied.status, 403);
      const missingReason = await request('/adjust', { uid: 'rm-owner', body: { cardId: 'rm-card', currentBalance: 100 } });
      assert.equal(missingReason.status, 400);
      const restored = await request('/adjust', { uid: 'rm-owner', body: { cardId: 'rm-card', currentBalance: 80, reason: 'Documented goodwill credit' } });
      assert.equal(restored.status, 409);
      const adjusted = await request('/adjust', { uid: 'rm-owner', body: { cardId: 'rm-card', currentBalance: 50, reason: 'Documented correction' } });
      assert.equal(adjusted.status, 200);
      const payload = await adjusted.json();
      const audit = (await db.doc(`giftCardAudit/${payload.auditId}`).get()).data();
      assert.equal(audit.action, 'balance_adjustment');
      assert.equal(audit.reason, 'Documented correction');
      assert.equal((await db.doc('giftCards/rm-card').get()).data().currentBalance, 50);
    });
    await check('IA-02 verified matching invite enrollment succeeds', async () => {
      const response = await request('/enroll', { uid: 'rm-invitee', body: { enrollmentCode: 'CI-REMEDIATE', name: 'Invitee' } });
      assert.equal(response.status, 200);
      assert.equal((await db.doc('users/rm-invitee').get()).data().salonId, 'salon-a');
    });
    await check('IA-02 unverified invite enrollment is rejected', async () => {
      await db.doc('salonEnrollmentLinks/CI-UNVERIFIED').set({
        linkId: 'CI-UNVERIFIED', salonId: 'salon-a', type: 'invite', email: 'invitee@example.com', status: 'active',
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
      });
      const response = await request('/enroll', { uid: 'rm-unverified', body: { enrollmentCode: 'CI-UNVERIFIED', name: 'Unverified' } });
      assert.equal(response.status, 403);
      assert.equal((await db.doc('users/rm-unverified').get()).exists, false);
    });
  } finally {
    server.close();
    await deleteApp(admin);
  }
}
