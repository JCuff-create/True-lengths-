import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { collection, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc } from 'firebase/firestore';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { createNotificationHandler } from '../src/server/notifications.ts';
import { markNotification, clearNotification } from '../src/lib/notificationInbox.ts';

export async function runNotificationChecks(testEnv, check) {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Notification tests require the emulator');
  const admin = initializeApp({ projectId: testEnv.projectId }, `notifications-${randomUUID()}`);
  const db = getFirestore(admin);
  const profiles = {
    'nt-owner': { role: 'owner', status: 'active', salonId: 'Salon-A' },
    'nt-stylist': { role: 'stylist', status: 'active', salonId: 'Salon-A' },
    'nt-customer': { role: 'customer', status: 'active', salonId: 'Salon-A' },
    'nt-peer': { role: 'customer', status: 'active', salonId: 'Salon-A' },
    'nt-disabled': { role: 'owner', status: 'disabled', salonId: 'Salon-A' },
    'nt-legacy': { role: 'owner', status: 'active' },
    'nt-owner-b': { role: 'owner', status: 'active', salonId: 'Salon-B' },
    'nt-customer-b': { role: 'customer', status: 'active', salonId: 'Salon-B' },
  };
  for (const [uid, data] of Object.entries(profiles)) await db.doc(`users/${uid}`).set({ ...data, name: uid });
  await db.doc('appointments/nt-booking').set({ salonId: 'Salon-A', customerId: 'nt-customer', stylistId: 'nt-stylist', status: 'upcoming', serviceName: 'Fixture' });
  await db.doc('notifications/nt-shared').set({ salonId: 'Salon-A', targetRole: 'all', title: 'Shared fixture', read: false });
  const app = express(); app.use(express.json());
  app.post('/send', createNotificationHandler({ db, verifyToken: async (token) => {
    if (!profiles[token]) throw new Error('Invalid fixture token');
    return { uid: token };
  } }));
  const server = app.listen(0, '127.0.0.1'); await new Promise((resolve) => server.once('listening', resolve));
  const post = (uid, body) => fetch(`http://127.0.0.1:${server.address().port}/send`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(uid ? { Authorization: `Bearer ${uid}` } : {}) }, body: JSON.stringify(body),
  });
  const announcement = () => ({ type: 'general', targetRole: 'customer', title: 'Staff announcement', message: 'Fixture only', requestId: randomUUID() });
  const client = (uid) => testEnv.authenticatedContext(uid).firestore();
  const count = async (uid) => (await db.collection(`users/${uid}/notifications`).get()).size;
  let sentAnnouncement;
  try {
    await check('notification API denies missing/invalid authentication, disabled and ambiguous membership', async () => {
      for (const [uid, status] of [[null, 401], ['invalid', 401], ['nt-disabled', 403], ['nt-legacy', 403]]) {
        assert.equal((await post(uid, announcement())).status, status);
      }
    });
    await check('customers and stylists cannot forge staff announcements, inventory alerts or loyalty awards', async () => {
      for (const uid of ['nt-customer', 'nt-stylist']) {
        for (const type of ['general', 'inventory_alert']) assert.equal((await post(uid, { ...announcement(), type })).status, 403);
      }
      for (const uid of ['nt-customer', 'nt-owner']) assert.equal((await post(uid, { ...announcement(), type: 'loyalty_reward' })).status, 400);
      assert.equal((await post('nt-owner', { ...announcement(), type: 'inventory_alert' })).status, 400);
    });
    await check('forged salon and recipient identities are rejected by direct API requests', async () => {
      for (const patch of [{ salonId: 'Salon-B' }, { recipientUid: 'nt-customer-b' }, { recipientUids: ['nt-customer-b'] }, { senderUid: 'nt-owner-b' }]) {
        assert.equal((await post('nt-owner', { ...announcement(), ...patch })).status, 400);
      }
      for (const uid of ['nt-owner-b', 'nt-peer']) assert.equal((await post(uid, { type: 'new_booking', appointmentId: 'nt-booking' })).status, 403);
    });
    await check('owner announcement delivery is salon-scoped, private and idempotent under concurrent retries', async () => {
      const body = announcement();
      sentAnnouncement = body;
      const responses = await Promise.all([post('nt-owner', body), post('nt-owner', body)]);
      assert(responses.every((response) => response.status === 200));
      const receipts = await Promise.all(responses.map((response) => response.json()));
      assert.equal(receipts.filter((receipt) => !receipt.replayed).length, 1);
      assert.equal(receipts[0].delivered, 2);
      assert.equal(await count('nt-customer'), 1); assert.equal(await count('nt-peer'), 1);
      for (const uid of ['nt-owner', 'nt-stylist', 'nt-disabled', 'nt-customer-b']) assert.equal(await count(uid), 0);
      assert.equal((await post('nt-owner', { ...body, message: 'Changed' })).status, 409);
    });
    await check('read and dismiss state belongs to each recipient and cannot edit or delete shared messages', async () => {
      const own = client('nt-customer');
      const delivery = (await db.collection('users/nt-customer/notifications').get()).docs[0];
      const notice = { ...delivery.data(), id: delivery.id };
      const ownRef = doc(own, delivery.ref.path);
      const peerRef = doc(client('nt-peer'), `users/nt-peer/notifications/${delivery.id}`);
      await assertSucceeds(markNotification(notice, true, own));
      assert.equal((await getDoc(peerRef)).data().read, false);
      for (const patch of [{ message: 'Forged' }, { targetRole: 'owner' }, { recipientUid: 'nt-peer' }, { salonId: 'Salon-B' }, { read: 'true' }]) {
        await assertFails(updateDoc(ownRef, patch));
      }
      await assertFails(getDoc(doc(client('nt-customer-b'), delivery.ref.path)));
      await assertFails(getDocs(collection(client('nt-peer'), 'users/nt-customer/notifications')));
      await assertFails(deleteDoc(doc(client('nt-peer'), delivery.ref.path)));
      await assertSucceeds(clearNotification(notice, own));
      assert.equal((await getDoc(peerRef)).exists(), true);
      assert.equal((await post('nt-owner', sentAnnouncement)).status, 200);
      assert.equal(await count('nt-customer'), 0, 'Retry must not recreate dismissed deliveries');
      for (const uid of ['nt-customer', 'nt-stylist', 'nt-owner']) {
        const shared = doc(client(uid), 'notifications/nt-shared');
        await assertFails(getDoc(shared)); await assertFails(getDocs(collection(client(uid), 'notifications')));
        await assertFails(updateDoc(shared, { read: true })); await assertFails(deleteDoc(shared));
        await assertFails(setDoc(doc(client(uid), 'notifications/nt-forged'), { targetRole: 'owner', message: 'Spoofed' }));
        await assertFails(setDoc(doc(client(uid), 'users/nt-customer/notifications/nt-forged'), { type: 'general' }));
      }
      await assert.rejects(markNotification({ id: 'nt-shared' }, true, own), /Shared messages/);
      await assert.rejects(clearNotification({ id: 'nt-shared' }, own), /Shared messages/);
    });
    await check('booking and service notifications validate action, assigned staff and server-derived recipients', async () => {
      const booking = { type: 'booking_confirmation', appointmentId: 'nt-booking', title: 'FORGED', message: 'FORGED' };
      assert.equal((await post('nt-customer', booking)).status, 200);
      const delivery = (await db.collection('users/nt-customer/notifications').get()).docs.find((doc) => doc.data().type === 'booking_confirmation');
      assert(!delivery.data().message.includes('FORGED'));
      assert.equal((await post('nt-customer', { type: 'new_booking', appointmentId: 'nt-booking' })).status, 200);
      assert.equal(await count('nt-owner'), 1); assert.equal(await count('nt-stylist'), 1);
      await db.doc('appointments/nt-booking').update({ status: 'in_progress' });
      assert.equal((await post('nt-customer', { type: 'status_update', appointmentId: 'nt-booking' })).status, 403);
      assert.equal((await post('nt-stylist', { type: 'status_update', appointmentId: 'nt-booking' })).status, 200);
      await db.doc('appointments/nt-booking').update({ status: 'canceled' });
      assert.equal((await post('nt-customer', { type: 'status_update', appointmentId: 'nt-booking' })).status, 200);
      await db.doc('appointments/nt-booking').update({ status: 'upcoming', customerId: 'nt-customer-b' });
      assert.equal((await post('nt-owner', booking)).status, 403);
      assert.equal(await count('nt-customer-b'), 0);
      await db.doc('appointments/nt-booking').update({ customerId: 'nt-customer', stylistId: 'nt-peer' });
      assert.equal((await post('nt-customer', { type: 'new_booking', appointmentId: 'nt-booking' })).status, 403);
    });
    await check('owner stock alerts reach authorized staff only and legacy appointment membership fails closed', async () => {
      assert.equal((await post('nt-owner', { ...announcement(), type: 'inventory_alert', targetRole: 'stylist' })).status, 200);
      await db.doc('appointments/nt-legacy').set({ customerId: 'nt-customer', stylistId: 'nt-stylist', status: 'upcoming' });
      assert.equal((await post('nt-owner', { type: 'new_booking', appointmentId: 'nt-legacy' })).status, 403);
    });
  } finally {
    server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await deleteApp(admin);
  }
}
