import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { collection, query, where, getDocs, doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField, increment, serverTimestamp } from 'firebase/firestore';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { createLoyaltyHandler } from '../src/server/loyalty.ts';

export async function runLoyaltyChecks(testEnv, check) {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Loyalty tests require the Firestore emulator');
  const admin = initializeApp({ projectId: testEnv.projectId }, `loyalty-${randomUUID()}`);
  const db = getFirestore(admin);
  const salonId = 'truelengths-main';
  const profiles = {
    'lp-customer': { role: 'customer', status: 'active', salonId },
    'lp-other-customer': { role: 'customer', status: 'active', salonId },
    'lp-owner': { role: 'owner', status: 'active', salonId },
    'lp-stylist': { role: 'stylist', status: 'active', salonId },
    'lp-other-stylist': { role: 'stylist', status: 'active', salonId },
    'lp-disabled': { role: 'customer', status: 'disabled', salonId },
    'lp-foreign-owner': { role: 'owner', status: 'active', salonId: 'foreign-salon' },
  };
  for (const [uid, profile] of Object.entries(profiles)) await db.doc(`users/${uid}`).set({ ...profile, uid, id: uid, name: 'Loyalty fixture', email: `${uid}@example.com`, loyaltyPoints: 400, loyaltyLifetimePoints: 400, loyaltyTier: 'Gold' });
  await db.doc('services/lp-service').set({ salonId, price: 75, name: 'Fixture service' });
  await db.doc('loyaltyRewards/lp-reward').set({ salonId, title: 'Fixture reward', pointsRequired: 100 });
  await db.doc('loyaltyRewards/lp-foreign').set({ salonId: 'foreign-salon', title: 'Foreign reward', pointsRequired: 1 });
  const client = (uid) => testEnv.authenticatedContext(uid, { email: `${uid}@example.com` }).firestore();
  const own = client('lp-customer');
  const ownRef = doc(own, 'users/lp-customer');
  const read = async () => (await db.doc('users/lp-customer').get()).data();
  const reset = async (points = 400, extra = {}) => db.doc('users/lp-customer').update({ loyaltyPoints: points, loyaltyLifetimePoints: points, loyaltyTier: 'Gold', ...extra });
  const appointment = async (extra = {}) => {
    const id = `lp-apt-${randomUUID()}`;
    await db.doc(`appointments/${id}`).set({ id, salonId, customerId: 'lp-customer', stylistId: 'lp-stylist', serviceId: 'lp-service', price: 75, status: 'upcoming', date: '2026-10-31', time: '10:00 AM', ...extra });
    return id;
  };
  const verifyToken = async (token) => {
    if (!profiles[token]) throw new Error('Rejected fixture token');
    return { uid: token };
  };
  const app = express(); app.use(express.json());
  app.post('/redeem', createLoyaltyHandler({ db, verifyToken, operation: 'redeem' }));
  app.post('/appointments/:appointmentId/status', createLoyaltyHandler({ db, verifyToken, operation: 'status' }));
  app.post('/timeout', createLoyaltyHandler({ db, verifyToken: async () => new Promise(() => {}), operation: 'redeem', timeoutMs: 25 }));
  const brokenStore = new Proxy(db, { get(target, key) {
    if (key === 'runTransaction') return async () => { throw new Error('Fixture storage failure'); };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  app.post('/failed', createLoyaltyHandler({ db: brokenStore, verifyToken, operation: 'redeem' }));
  const server = app.listen(0, '127.0.0.1'); await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, uid, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(uid ? { Authorization: `Bearer ${uid}` } : {}) }, body: JSON.stringify(body) });
  const redeem = (requestId = randomUUID(), uid = 'lp-customer', extra = {}) => post('/redeem', uid, { rewardId: 'lp-reward', requestId, ...extra });
  const status = (id, uid = 'lp-owner', value = 'completed') => post(`/appointments/${id}/status`, uid, { status: value, points: 999999, customerUid: 'lp-other-customer' });
  try {
    await check('profile owner and stylist access is bounded by explicit salon membership', async () => {
      const owner = client('lp-owner');
      const foreign = doc(owner, 'users/lp-foreign-owner');
      await assertFails(getDoc(foreign));
      await assertFails(updateDoc(foreign, { status: 'disabled' }));
      await assertFails(deleteDoc(foreign));
      await assertFails(getDocs(collection(owner, 'users')));
      await assertSucceeds(getDocs(query(collection(owner, 'users'), where('salonId', '==', salonId))));
      await assertFails(getDocs(query(collection(owner, 'users'), where('salonId', '==', 'foreign-salon'))));
      await assertFails(updateDoc(doc(owner, 'users/lp-customer'), { salonId: 'foreign-salon' }));
      await assertFails(updateDoc(doc(owner, 'loyaltyRewards/lp-foreign'), { pointsRequired: 1 }));
      await assertFails(setDoc(doc(owner, 'loyaltyRewards/lp-forged-salon'), { salonId: 'foreign-salon', pointsRequired: 1 }));
      await assertSucceeds(updateDoc(doc(owner, 'loyaltyRewards/lp-reward'), { pointsRequired: 100 }));
      await assertSucceeds(updateDoc(doc(owner, 'users/lp-other-stylist'), { name: 'Salon stylist' }));
      await assertFails(updateDoc(doc(owner, 'users/lp-other-stylist'), { status: 'disabled' }));
      await assertFails(updateDoc(doc(owner, 'users/lp-other-stylist'), { status: 'pending' }));
      await assertSucceeds(getDocs(query(collection(client('lp-stylist'), 'users'), where('salonId', '==', salonId), where('role', 'in', ['customer', 'stylist']))));
      await assertFails(getDoc(doc(client('lp-foreign-owner'), 'users/lp-customer')));
    });
    await check('loyalty APIs ignore forged salon claims and reject missing explicit memberships', async () => {
      await db.doc('users/lp-legacy').set({ role: 'customer', status: 'active', name: 'Legacy' });
      profiles['lp-legacy'] = { role: 'customer', status: 'active' };
      assert.equal((await redeem(randomUUID(), 'lp-legacy', { salonId })).status, 403);
      const apt = await appointment({ salonId: 'foreign-salon' });
      assert.equal((await post(`/appointments/${apt}/status`, 'lp-owner', { status: 'completed', salonId: 'foreign-salon' })).status, 403);
      const legacy = await appointment();
      await db.doc(`appointments/${legacy}`).update({ salonId: (await import('firebase-admin/firestore')).FieldValue.delete() });
      assert.equal((await status(legacy)).status, 403);
      await db.doc('loyaltyRewards/lp-legacy').set({ title: 'Legacy', pointsRequired: 1 });
      assert.equal((await post('/redeem', 'lp-customer', { rewardId: 'lp-legacy', requestId: randomUUID(), salonId })).status, 403);
    });
    await check('customers cannot update, increment, delete or replace protected profile fields', async () => {
      for (const patch of [
        { loyaltyPoints: 9999 }, { loyaltyPoints: -1 }, { loyaltyPoints: increment(100) }, { loyaltyPoints: deleteField() },
        { loyaltyTier: 'Diamond' }, { loyaltyTier: deleteField() }, { loyaltyLifetimePoints: 9999 },
        { role: 'owner' }, { status: 'disabled' }, { salonId: 'other' }, { uid: 'other' }, { id: 'other' },
        { email: 'spoof@example.com' }, { memberSince: '1900' }, { createdAt: new Date() }, { isAdmin: true }, { name: 'Looks safe', loyaltyPoints: 9999 },
      ]) await assertFails(updateDoc(ownRef, patch));
      await assertFails(setDoc(ownRef, { name: 'Replace the whole profile' }));
      await assertFails(deleteDoc(ownRef));
      assert.equal((await read()).loyaltyPoints, 400); assert.equal((await read()).role, 'customer');
    });
    await check('approved personal edits succeed without changing protected values; invalid edits fail', async () => {
      await assertSucceeds(updateDoc(ownRef, { name: 'Personal name', phone: '555-0100', avatar: 'https://images.unsplash.com/photo-1', hairType: '4C', notes: 'Customer care preferences', updatedAt: serverTimestamp() }));
      for (const patch of [{ name: '' }, { name: 'x'.repeat(121) }, { phone: 123 }, { avatar: 'javascript:alert(1)' }, { notes: 'x'.repeat(2001) }, { updatedAt: 'forged' }]) await assertFails(updateDoc(ownRef, patch));
      const profile = await read(); assert.equal(profile.name, 'Personal name'); assert.equal(profile.loyaltyPoints, 400); assert.equal(profile.salonId, salonId);
    });
    await check('profile creation cannot mint loyalty balances, tiers, privileges or foreign memberships', async () => {
      const seed = (uid) => ({ uid, id: uid, name: 'New customer', email: `${uid}@example.com`, role: 'customer', status: 'active', salonId, loyaltyPoints: 0, loyaltyTier: 'Gold', createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      const uid = `lp-new-${randomUUID()}`;
      await assertFails(setDoc(doc(client(uid), `users/${uid}`), seed(uid)));
      for (const patch of [{ loyaltyPoints: 5000 }, { loyaltyPoints: -1 }, { loyaltyTier: 'Diamond' }, { loyaltyLifetimePoints: 999 }, { role: 'owner' }, { status: 'pending' }, { salonId: 'foreign' }, { uid: 'spoof' }, { email: 'spoof@example.com' }, { isAdmin: true }, { createdAt: new Date('2000-01-01') }]) {
        const key = `lp-new-${randomUUID()}`; await assertFails(setDoc(doc(client(key), `users/${key}`), { ...seed(key), ...patch }));
      }
    });
    await check('owners cannot bypass trusted operations with direct loyalty balance or tier writes', async () => {
      const owner = client('lp-owner');
      for (const patch of [{ loyaltyPoints: 9000 }, { loyaltyTier: 'Diamond' }, { loyaltyLifetimePoints: 9000 }]) await assertFails(updateDoc(doc(owner, 'users/lp-customer'), patch));
    });
    await check('customers cannot forge completed bookings, prices or award markers', async () => {
      const draft = { customerId: 'lp-customer', stylistId: 'lp-stylist', serviceId: 'lp-service', salonId, price: 75, status: 'upcoming' };
      for (const patch of [{ status: 'completed' }, { status: 'in_progress' }, { price: 99999 }, { loyaltyAwardId: 'fake' }, { loyaltyPointsAwarded: 500 }, { completedAt: new Date() }, { salonId: 'foreign' }]) {
        await assertFails(setDoc(doc(own, `appointments/lp-forged-${randomUUID()}`), { ...draft, ...patch }));
      }
      const apt = await appointment(); const ref = doc(own, `appointments/${apt}`);
      await assertFails(setDoc(doc(own, `appointments/lp-new-${randomUUID()}`), draft));
      await assertFails(updateDoc(ref, { status: 'completed' })); await assertFails(updateDoc(ref, { price: 99999 }));
      await assertSucceeds(updateDoc(ref, { status: 'canceled' })); await assertFails(updateDoc(ref, { status: 'upcoming' }));
      assert.equal((await read()).loyaltyPoints, 400);
    });
    await check('direct staff completion and stylist reassignment cannot bypass the server award flow', async () => {
      const apt = await appointment();
      for (const uid of ['lp-owner', 'lp-stylist']) await assertFails(updateDoc(doc(client(uid), `appointments/${apt}`), { status: 'completed' }));
      await assertFails(updateDoc(doc(client('lp-other-stylist'), `appointments/${apt}`), { stylistId: 'lp-other-stylist' }));
      await assertFails(updateDoc(doc(client('lp-stylist'), `appointments/${apt}`), { customerId: 'lp-other-customer' }));
    });
    await check('loyalty APIs reject signed-out/invalid sessions, disabled users and unauthorized awards', async () => {
      const apt = await appointment();
      for (const uid of [null, 'invalid']) {
        assert.equal((await redeem(randomUUID(), uid)).status, 401); assert.equal((await status(apt, uid)).status, 401);
      }
      assert.equal((await redeem(randomUUID(), 'lp-disabled')).status, 403);
      for (const uid of ['lp-customer', 'lp-other-stylist', 'lp-foreign-owner']) assert.equal((await status(apt, uid)).status, 403);
      assert.equal((await status(apt, 'lp-stylist', 'in_progress')).status, 200);
      assert.equal((await read()).loyaltyPoints, 400);
    });
    await check('completion and award commit atomically once under concurrent owner/stylist retries', async () => {
      await reset(); const apt = await appointment();
      const responses = await Promise.all([status(apt, 'lp-owner'), status(apt, 'lp-stylist')]);
      assert(responses.every((response) => response.status === 200));
      const receipts = await Promise.all(responses.map((response) => response.json()));
      assert.equal(receipts.filter((receipt) => receipt.replayed === false).length, 1);
      assert.equal(receipts[0].pointsAwarded, 75); assert.equal((await read()).loyaltyPoints, 475);
      assert.equal((await read()).loyaltyLifetimePoints, 475); assert.equal((await db.doc(`appointments/${apt}`).get()).data().status, 'completed');
      assert.equal((await status(apt)).status, 200); assert.equal((await read()).loyaltyPoints, 475);
      assert.equal((await status(apt, 'lp-owner', 'upcoming')).status, 409);
    });
    await check('different completed services preserve all concurrent awards and derive the tier on the server', async () => {
      await reset(450); const a = await appointment(); const b = await appointment();
      const responses = await Promise.all([status(a), status(b)]); assert(responses.every((response) => response.status === 200));
      assert.equal((await read()).loyaltyPoints, 600); assert.equal((await read()).loyaltyLifetimePoints, 600); assert.equal((await read()).loyaltyTier, 'Platinum');
    });
    await check('legacy completed/canceled bookings and mismatched prices cannot mint retroactive or inflated points', async () => {
      await reset();
      for (const extra of [{ status: 'completed' }, { status: 'canceled' }, { price: 999999 }, { serviceId: 'missing-service' }]) {
        const apt = await appointment(extra); assert.equal((await status(apt)).status, 409);
      }
      assert.equal((await read()).loyaltyPoints, 400);
    });
    await check('guest services can complete without creating a loyalty account or points', async () => {
      const guest = `guest-${randomUUID()}`; const apt = await appointment({ customerId: guest });
      const response = await status(apt); assert.equal(response.status, 200); assert.equal((await response.json()).pointsAwarded, 0);
      assert.equal((await db.doc(`users/${guest}`).get()).exists, false);
    });
    await check('fractional service dollars round down and free services cannot mint points', async () => {
      await reset();
      for (const [price, expected] of [[75.99, 75], [0, 0]]) {
        const serviceId = `lp-cents-${randomUUID()}`; await db.doc(`services/${serviceId}`).set({ salonId, price });
        const apt = await appointment({ serviceId, price }); const response = await status(apt);
        assert.equal(response.status, 200); assert.equal((await response.json()).pointsAwarded, expected);
      }
      assert.equal((await read()).loyaltyPoints, 475);
    });
    await check('invalid legacy balances or point overflow never award or spend points', async () => {
      await reset(-1); assert.equal((await redeem()).status, 409);
      await reset(1000000000); const apt = await appointment(); assert.equal((await status(apt)).status, 409);
      assert.equal((await db.doc(`appointments/${apt}`).get()).data().status, 'upcoming');
      assert.equal((await read()).loyaltyPoints, 1000000000);
    });
    await check('redemption uses the server catalog cost and authenticated customer, not request amounts or targets', async () => {
      await reset(); const beforeOther = (await db.doc('users/lp-other-customer').get()).data().loyaltyPoints;
      const response = await redeem(randomUUID(), 'lp-customer', { pointsRequired: -10000, points: 9000, customerUid: 'lp-other-customer', salonId: 'foreign' });
      assert.equal(response.status, 200); const receipt = await response.json();
      assert.equal(receipt.pointsSpent, 100); assert.equal(receipt.balance, 300); assert.equal((await read()).loyaltyPoints, 300);
      assert.equal((await db.doc('users/lp-other-customer').get()).data().loyaltyPoints, beforeOther);
      assert.equal((await db.doc(`users/lp-customer/notifications/${receipt.transactionId}`).get()).exists, true);
    });
    await check('retrying one redemption commits exactly one debit and immutable receipt', async () => {
      await reset(); const requestId = randomUUID();
      const responses = await Promise.all([redeem(requestId), redeem(requestId)]); assert(responses.every((response) => response.status === 200));
      const receipts = await Promise.all(responses.map((response) => response.json()));
      assert.equal(receipts[0].transactionId, receipts[1].transactionId); assert.equal(receipts.filter((receipt) => receipt.replayed).length, 1);
      assert.equal((await read()).loyaltyPoints, 300);
      assert.equal((await redeem(requestId)).status, 200); assert.equal((await read()).loyaltyPoints, 300);
      assert.equal((await redeem(requestId, 'lp-customer', { rewardId: 'lp-foreign' })).status, 409);
    });
    await check('simultaneous redemptions cannot overspend the balance or demote an earned tier', async () => {
      await reset(150, { loyaltyLifetimePoints: 600, loyaltyTier: 'Platinum' });
      const responses = await Promise.all([redeem(), redeem()]);
      assert.equal(responses.filter((response) => response.status === 200).length, 1);
      assert.equal(responses.filter((response) => response.status === 409).length, 1);
      const profile = await read(); assert.equal(profile.loyaltyPoints, 50); assert.equal(profile.loyaltyLifetimePoints, 600); assert.equal(profile.loyaltyTier, 'Platinum');
    });
    await check('invalid catalog costs, insufficient points and foreign rewards cause no debit', async () => {
      await reset(50); assert.equal((await redeem()).status, 409);
      assert.equal((await redeem(randomUUID(), 'lp-customer', { rewardId: 'lp-foreign' })).status, 403);
      for (const pointsRequired of [-100, 0, 1.5, 1000000001]) {
        const rewardId = `lp-invalid-${randomUUID()}`; await db.doc(`loyaltyRewards/${rewardId}`).set({ salonId, title: 'Invalid cost', pointsRequired });
        assert.equal((await redeem(randomUUID(), 'lp-customer', { rewardId })).status, 409);
      }
      assert.equal((await read()).loyaltyPoints, 50);
    });
    await check('loyalty receipts cannot be forged, edited, deleted or read by other customers', async () => {
      await reset(); const response = await redeem(); const receipt = await response.json(); const path = `loyaltyTransactions/${receipt.transactionId}`;
      await assertSucceeds(getDoc(doc(own, path)));
      await assertFails(getDoc(doc(client('lp-other-customer'), path)));
      await assertFails(getDoc(doc(client('lp-foreign-owner'), path)));
      for (const uid of ['lp-customer', 'lp-owner']) {
        await assertFails(updateDoc(doc(client(uid), path), { pointsDelta: 9000 }));
        await assertFails(deleteDoc(doc(client(uid), path)));
        await assertFails(setDoc(doc(client(uid), `loyaltyTransactions/fake-${randomUUID()}`), { customerUid: uid, salonId, pointsDelta: 9000 }));
      }
    });
    await check('timeouts and storage failures never confirm a redemption or modify balances', async () => {
      await reset();
      assert.equal((await post('/timeout', 'lp-customer', { rewardId: 'lp-reward', requestId: randomUUID() })).status, 504);
      assert.equal((await post('/failed', 'lp-customer', { rewardId: 'lp-reward', requestId: randomUUID() })).status, 503);
      assert.equal((await read()).loyaltyPoints, 400);
    });
  } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await deleteApp(admin); }
}
