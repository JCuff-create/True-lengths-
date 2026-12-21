import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createRateLimit, resetRateLimits, useDistributedRateLimitStore } from '../src/server/rateLimit.ts';
import { createAvatarReadHandler } from '../src/server/avatarAccess.ts';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc } from 'firebase/firestore';

export async function runLaunchBlockerChecks(testEnv, check) {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Launch blocker tests require the Firestore emulator');
  const admin = initializeApp({ projectId: testEnv.projectId }, `launch-${randomUUID()}`);
  const db = getFirestore(admin);

  await db.doc('users/salon-a-owner').set({ role: 'owner', status: 'active', salonId: 'salon-a' });
  await db.doc('users/salon-a-customer').set({ role: 'customer', status: 'active', salonId: 'salon-a' });
  await db.doc('users/salon-b-customer').set({ role: 'customer', status: 'active', salonId: 'salon-b' });
  await db.doc('users/salon-a-stylist').set({ role: 'stylist', status: 'active', salonId: 'salon-a' });
  await db.doc('publicStylists/salon-a-stylist').set({ id: 'salon-a-stylist', salonId: 'salon-a', active: true, name: 'Stylist A' });

  const tokens = {
    'salon-a-owner': { uid: 'salon-a-owner' },
    'salon-a-customer': { uid: 'salon-a-customer' },
    'salon-b-customer': { uid: 'salon-b-customer' },
    'salon-a-stylist': { uid: 'salon-a-stylist' },
  };

  const privateImage = { bytes: Buffer.from('private-a'), contentType: 'image/jpeg' };
  const publicImage = { bytes: Buffer.from('public-a'), contentType: 'image/jpeg' };
  const app = express();
  app.get('/avatars/:uid', createAvatarReadHandler({
    db,
    verifyToken: async (token) => {
      if (!tokens[token]) throw new Error('invalid');
      return tokens[token];
    },
    readPrivateAvatar: async (uid) => (uid === 'salon-a-customer' || uid === 'salon-a-stylist' ? privateImage : null),
    readPublicStylistAvatar: async (uid) => (uid === 'salon-a-stylist' ? publicImage : null),
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    await check('anonymous readers can fetch explicitly public stylist images only', async () => {
      const publicResponse = await fetch(`${base}/avatars/salon-a-stylist`);
      assert.equal(publicResponse.status, 200);
      assert.equal(await publicResponse.text(), 'public-a');
      const privateResponse = await fetch(`${base}/avatars/salon-a-customer`);
      assert.equal(privateResponse.status, 401);
    });

    await check('private avatars stay inside the salon and authorization boundary', async () => {
      const self = await fetch(`${base}/avatars/salon-a-customer`, { headers: { Authorization: 'Bearer salon-a-customer' } });
      assert.equal(self.status, 200);
      const stylist = await fetch(`${base}/avatars/salon-a-customer`, { headers: { Authorization: 'Bearer salon-a-stylist' } });
      assert.equal(stylist.status, 200);
      const otherSalon = await fetch(`${base}/avatars/salon-a-customer`, { headers: { Authorization: 'Bearer salon-b-customer' } });
      assert.equal(otherSalon.status, 403);
    });

    await check('distributed rate limits share one Firestore counter across limiter instances', async () => {
      resetRateLimits();
      useDistributedRateLimitStore(db);
      const route = `shared-${randomUUID()}`;
      const instanceA = createRateLimit({ route, max: 2, windowMs: 60_000 });
      const instanceB = createRateLimit({ route, max: 2, windowMs: 60_000 });
      const statuses = [];
      const run = (limiter) => new Promise((resolve) => {
        const req = { ip: '203.0.113.10', socket: { remoteAddress: '203.0.113.10' } };
        const res = {
          setHeader() {},
          status(code) { statuses.push(code); return this; },
          json() { resolve(); return this; },
        };
        limiter(req, res, () => { statuses.push(200); resolve(); });
      });
      await run(instanceA);
      await run(instanceB);
      await run(instanceA);
      assert.deepEqual(statuses, [200, 200, 429]);
      useDistributedRateLimitStore(null);
    });

    await check('clients cannot read or write shared rate-limit documents', async () => {
      const customer = testEnv.authenticatedContext('salon-a-customer').firestore();
      await assertFails(getDoc(doc(customer, 'apiRateLimits/counter')));
      await assertFails(setDoc(doc(customer, 'apiRateLimits/counter'), { count: 1 }));
      await testEnv.withSecurityRulesDisabled(async (context) => {
        await assertSucceeds(setDoc(doc(context.firestore(), 'apiRateLimits/counter'), { count: 1, resetAt: Date.now() + 1000 }));
      });
    });
  } finally {
    server.close();
    useDistributedRateLimitStore(null);
    await deleteApp(admin);
  }
}
