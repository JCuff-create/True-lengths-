import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import express from 'express';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, query, where, setDoc, updateDoc, writeBatch, serverTimestamp } from 'firebase/firestore';
import { createAiAccess, aiLimits, AI_MAX_SYSTEM_BYTES, AI_MAX_OUTPUT_TOKENS } from '../src/server/aiAccess.ts';
import { createAssistantHandler } from '../src/server/assistant.ts';
import { createNotificationHandler } from '../src/server/notifications.ts';

const projectId = 'demo-truelengths-staging';
for (const key of ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
  assert.match(process.env[key] || '', /^127\.0\.0\.1:\d+$/, `${key} must point to localhost`);
}
assert.equal(process.env.GCLOUD_PROJECT, projectId, 'Only the demo staging project is permitted');
const output = process.env.READINESS_OUTPUT;
assert(output && output.startsWith('/private/tmp/'), 'Write results only to /private/tmp');
const testEnv = await initializeTestEnvironment({ projectId, firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') } });
const apps = [initializeApp({ projectId }, `readiness-a-${randomUUID()}`), initializeApp({ projectId }, `readiness-b-${randomUUID()}`)];
const databases = apps.map((app) => getFirestore(app));
const db = databases[0];
const auth = getAuth(apps[0]);
const report = {
  target: { projectId, firestore: process.env.FIRESTORE_EMULATOR_HOST, auth: process.env.FIREBASE_AUTH_EMULATOR_HOST },
  scope: 'Bounded local two-salon smoke workload; not a Cloud Run capacity test. Synthetic identities; mocked AI only.',
  onboarding: [], isolation: [], workloads: {},
};
const identities = new Map();
const client = (uid) => testEnv.authenticatedContext(uid, { email: identities.get(uid).email, email_verified: true }).firestore();
async function identity(uid) {
  const email = `${uid}@synthetic.example.test`;
  await auth.createUser({ uid, email, password: 'Synthetic-only-972!x', emailVerified: true });
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Synthetic-only-972!x', returnSecureToken: true }),
  });
  assert.equal(response.status, 200);
  const { idToken } = await response.json();
  identities.set(uid, { uid, email, idToken });
  return identities.get(uid);
}
function profile(uid, role, salonId, status = 'active') {
  return { uid, id: uid, email: identities.get(uid).email, name: uid, role, status, salonId, loyaltyPoints: 0, loyaltyTier: 'Gold' };
}
async function outcome(label, work, expectDenied = false) {
  const start = performance.now();
  try {
    await work();
    return { label, outcome: 'allowed', expected: expectDenied ? 'denied' : 'allowed', expectationMet: !expectDenied, ms: performance.now() - start };
  } catch (error) {
    const denied = error.code === 'permission-denied';
    if (!denied) throw error;
    return { label, outcome: 'permission-denied', expected: expectDenied ? 'denied' : 'allowed', expectationMet: expectDenied, ms: performance.now() - start };
  }
}
const metric = () => ({ documentReadAttempts: 0, transactionAttempts: 0, writeAttempts: 0, committedWrites: 0 });
// SDK-boundary instrumentation, not Firestore billing. Includes retries and
// missing-document reads, excludes rule-dependent reads and Auth operations.
function instrument(store, count) {
  const wrapRef = (ref) => new Proxy(ref, { get(target, key) {
    if (key === 'get') return async (...args) => { const snapshot = await target.get(...args); count.documentReadAttempts += snapshot.docs ? snapshot.size : 1; return snapshot; };
    if (['where', 'select', 'limit', 'orderBy'].includes(key)) return (...args) => wrapRef(target[key](...args));
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
  return new Proxy(store, { get(target, key) {
    if (key === 'doc' || key === 'collection') return (...args) => wrapRef(target[key](...args));
    if (key === 'runTransaction') return async (work, options) => {
      let finalWrites = 0;
      const result = await target.runTransaction(async (tx) => {
        count.transactionAttempts++; finalWrites = 0;
        const wrapped = new Proxy(tx, { get(transaction, method) {
          if (method === 'get') return async (ref) => {
            const snapshot = await transaction.get(ref); count.documentReadAttempts += snapshot.docs ? snapshot.size : 1; return snapshot;
          };
          if (method === 'getAll') return async (...refs) => { const snapshots = await transaction.getAll(...refs); count.documentReadAttempts += snapshots.length; return snapshots; };
          if (['create', 'set', 'update', 'delete'].includes(method)) return (...args) => {
            count.writeAttempts++; finalWrites++; transaction[method](...args); return wrapped;
          };
          const value = Reflect.get(transaction, method); return typeof value === 'function' ? value.bind(transaction) : value;
        } });
        return work(wrapped);
      }, options);
      count.committedWrites += finalWrites;
      return result;
    };
    const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
  } });
}
async function pool(items, concurrency, work) {
  let index = 0;
  const results = [];
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (index < items.length) { const item = items[index++]; results.push(await work(item)); }
  }));
  return results;
}
function summarize(samples, durationMs, extra = {}) {
  const sorted = samples.map((sample) => sample.ms).sort((a, b) => a - b);
  const statuses = {};
  for (const sample of samples) statuses[sample.status] = (statuses[sample.status] || 0) + 1;
  const quantile = (p) => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] || 0;
  return { attempts: samples.length, durationMs, p50Ms: quantile(.5), p95Ms: quantile(.95), p99Ms: quantile(.99), statuses,
    non2xxRate: samples.filter((sample) => sample.status < 200 || sample.status >= 300).length / samples.length,
    serverErrorRate: samples.filter((sample) => sample.status >= 500).length / samples.length, ...extra };
}
let server;
try {
  await testEnv.clearFirestore();
  // Automated test-fixture provisioning is a prototype of the proposed control
  // plane, NOT an existing product onboarding API. No manual document edits.
  for (const salonId of ['Salon-A', 'Salon-B']) {
    const ownerUid = `${salonId}-owner`;
    const ids = [ownerUid, `${salonId}-staff-0`, `${salonId}-staff-1`, ...Array.from({ length: 10 }, (_, i) => `${salonId}-customer-${i}`)];
    await pool(ids, 4, identity);
    const provision = async () => db.runTransaction(async (tx) => {
      const ref = db.doc(`salons/${salonId}`);
      if ((await tx.get(ref)).exists) return 'replayed';
      tx.create(ref, { salonId, name: `Synthetic ${salonId}`, status: 'active', ownerUid });
      tx.create(db.doc(`users/${ownerUid}`), profile(ownerUid, 'owner', salonId));
      return 'created';
    });
    const first = await provision(); const second = await provision();
    assert.equal(first, 'created'); assert.equal(second, 'replayed');
    report.onboarding.push({ label: `${salonId}: automated synthetic salon/owner fixture`, first, retry: second, productEndpoint: false });
    for (let i = 0; i < 2; i++) {
      const uid = `${salonId}-staff-${i}`;
      const code = `${salonId}-INVITE-${i}`;
      await setDoc(doc(client(ownerUid), 'staffInvites', code), {
        inviteId: code, email: identities.get(uid).email, role: 'stylist', status: 'pending', salonId,
      });
      const enroll = async (membership) => {
        const staff = client(uid); const batch = writeBatch(staff);
        batch.set(doc(staff, 'users', uid), { ...profile(uid, 'stylist', membership, 'pending'), inviteCode: code, createdAt: serverTimestamp() });
        batch.update(doc(staff, 'staffInvites', code), { status: 'used', usedByUid: uid, updatedAt: serverTimestamp() });
        await batch.commit();
      };
      if (i === 0) report.onboarding.push(await outcome(`${salonId}: current frontend default salon staff signup`, () => enroll('truelengths-main'), true));
      report.onboarding.push(await outcome(`${salonId}: invite-derived membership enrollment (proposed wiring)`, () => enroll(salonId)));
      report.onboarding.push(await outcome(`${salonId}: owner approves same-salon staff`, () => updateDoc(doc(client(ownerUid), 'users', uid), { status: 'active' })));
    }
    const signupUid = `${salonId}-customer-0`;
    report.onboarding.push(await outcome(`${salonId}: current rules reject tenant-specific customer signup`, () => setDoc(doc(client(signupUid), 'users', signupUid), profile(signupUid, 'customer', salonId)), true));
    const batch = db.batch();
    for (let i = 0; i < 10; i++) batch.create(db.doc(`users/${salonId}-customer-${i}`), profile(`${salonId}-customer-${i}`, 'customer', salonId));
    batch.create(db.doc(`services/${salonId}-service`), { salonId, name: 'Synthetic service', price: 75, durationMinutes: 60 });
    await batch.commit();
  }
  report.isolation.push(await outcome('A owner reads B profile', () => getDoc(doc(client('Salon-A-owner'), 'users/Salon-B-customer-0')), true));
  report.isolation.push(await outcome('A owner lists A profiles', () => getDocs(query(collection(client('Salon-A-owner'), 'users'), where('salonId', '==', 'Salon-A')))));
  report.isolation.push(await outcome('A owner disables B staff', () => updateDoc(doc(client('Salon-A-owner'), 'users/Salon-B-staff-0'), { status: 'disabled' }), true));
  await db.doc('appointments/readiness-B').set({ salonId: 'Salon-B', customerId: 'Salon-B-customer-0', stylistId: 'Salon-B-staff-0', status: 'upcoming' });
  await db.doc('formulas/readiness-B').set({ salonId: 'Salon-B', customerId: 'Salon-B-customer-0', notes: 'Synthetic formula' });
  report.isolation.push(await outcome('A staff reads B appointment (known gap)', () => getDoc(doc(client('Salon-A-staff-0'), 'appointments/readiness-B')), true));
  report.isolation.push(await outcome('A staff reads B formula (known gap)', () => getDoc(doc(client('Salon-A-staff-0'), 'formulas/readiness-B')), true));
  report.isolation.push(await outcome('A owner revokes B invitation (known gap)', () => updateDoc(doc(client('Salon-A-owner'), 'staffInvites/Salon-B-INVITE-0'), { status: 'revoked' }), true));
  await updateDoc(doc(client('Salon-A-owner'), 'users/Salon-A-staff-1'), { status: 'disabled' });
  report.onboarding.push(await outcome('Disabled staff loses operational formula access', () => getDoc(doc(client('Salon-A-staff-1'), 'formulas/readiness-B')), true));
  await auth.revokeRefreshTokens('Salon-A-staff-1');
  await auth.updateUser('Salon-A-staff-1', { disabled: true });
  try { await auth.verifyIdToken(identities.get('Salon-A-staff-1').idToken, true); report.onboarding.push({ label: 'Auth-emulator disabled session', denied: false }); }
  catch { report.onboarding.push({ label: 'Auth-emulator disabled session', denied: true }); }
  // Restore this synthetic identity for a controlled load cohort only.
  await auth.updateUser('Salon-A-staff-1', { disabled: false });
  await updateDoc(doc(client('Salon-A-owner'), 'users/Salon-A-staff-1'), { status: 'active' });
  await identityRefresh('Salon-A-staff-1');

  const bookingSamples = []; const raceStart = performance.now(); let duplicates = 0;
  for (let pair = 0; pair < 10; pair++) {
    const salonId = pair % 2 ? 'Salon-B' : 'Salon-A';
    const date = `2026-12-${String(pair + 1).padStart(2, '0')}`;
    const results = await Promise.all([0, 1].map(async (customer) => {
      const start = performance.now();
      try {
        await setDoc(doc(client(`${salonId}-customer-${customer}`), 'appointments', `race-${pair}-${customer}`), {
          salonId, customerId: `${salonId}-customer-${customer}`, stylistId: `${salonId}-staff-0`, serviceId: `${salonId}-service`,
          status: 'upcoming', price: 75, date, time: '10:00 AM',
        });
        return { status: 200, ms: performance.now() - start };
      } catch { return { status: 500, ms: performance.now() - start }; }
    }));
    bookingSamples.push(...results);
    const actual = await db.collection('appointments').where('salonId', '==', salonId).where('date', '==', date).get();
    duplicates += Math.max(0, actual.size - 1);
  }
  report.workloads.bookingRace = summarize(bookingSamples, performance.now() - raceStart, {
    simultaneousCustomersPerSlot: 2, slotPairs: 10, extraBookingsBeyondOnePerSlot: duplicates,
    committedDocumentWrites: bookingSamples.filter((sample) => sample.status === 200).length,
    readCount: 'Not metered: client rule-dependent reads and verification queries excluded',
    scope: 'Existing rules with explicit fixture membership; current UI still hard-codes default salon. No slot-lock prototype is substituted.',
  });

  const aiMetrics = metric(); const notificationMetrics = metric();
  const provider = { calls: 0, inputJsonBytes: 0, reservedUnits: 0, outputCapTokens: 0 };
  const app = express(); app.use(express.json());
  const verifyToken = async (token) => auth.verifyIdToken(token, true);
  const fixedTime = Date.parse('2026-11-07T12:00:10Z');
  databases.forEach((database, instance) => {
    const access = createAiAccess({ db: instrument(database, aiMetrics), verifyToken, limits: aiLimits({}), now: () => fixedTime });
    app.post(`/instance-${instance}/ai`, createAssistantHandler('customer', { access, model: 'synthetic-provider', generate: async (request) => {
      provider.calls++; const bytes = Buffer.byteLength(JSON.stringify(request.contents));
      provider.inputJsonBytes += bytes; provider.reservedUnits += bytes + AI_MAX_SYSTEM_BYTES + AI_MAX_OUTPUT_TOKENS;
      provider.outputCapTokens += AI_MAX_OUTPUT_TOKENS;
      await new Promise((resolve) => setTimeout(resolve, 20)); return { text: 'Synthetic reply only.' };
    } }));
  });
  app.post('/notifications', createNotificationHandler({ db: instrument(db, notificationMetrics), verifyToken }));
  server = app.listen(0, '127.0.0.1'); await new Promise((resolve) => server.once('listening', resolve));
  async function post(path, uid, body) {
    const start = performance.now();
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${identities.get(uid).idToken}` }, body: JSON.stringify(body),
    });
    const payload = await response.json(); return { status: response.status, ms: performance.now() - start, payload };
  }
  const burst = Array.from({ length: 8 }, (_, index) => ({ index, salonId: index % 2 ? 'Salon-B' : 'Salon-A', requestId: randomUUID() }));
  const notificationStart = performance.now();
  const notifications = await pool(burst, 4, ({ salonId, requestId }) => post('/notifications', `${salonId}-owner`, {
    type: 'general', targetRole: 'customer', title: 'Synthetic burst', message: 'Local emulator only', requestId,
  }));
  report.workloads.notifications = summarize(notifications, performance.now() - notificationStart, {
    concurrency: 4, recipientsPerAnnouncement: 10, deliveries: notifications.reduce((sum, sample) => sum + (sample.payload.delivered || 0), 0), databaseOperations: notificationMetrics,
  });
  const cohort = [...identities.keys()].filter((uid) => uid.startsWith('Salon-A'));
  const aiJobs = Array.from({ length: 78 }, (_, index) => ({ uid: cohort[index % cohort.length], instance: index % 2 }));
  const aiStart = performance.now();
  const ai = await pool(aiJobs, 4, ({ uid, instance }) => post(`/instance-${instance}/ai`, uid, { prompt: 'Synthetic hair-care question', history: [] }));
  const callsBeforeOtherSalon = provider.calls;
  const otherSalon = await post('/instance-1/ai', 'Salon-B-customer-0', { prompt: 'Synthetic hair-care question', history: [] });
  report.workloads.ai = summarize(ai, performance.now() - aiStart, {
    concurrency: 4, localApiInstances: 2, independentFirestoreClients: 2,
    logicalTime: 'Fixed synthetic UTC minute; not a sustained real-time traffic test', limits: aiLimits({}),
    exhaustedQuotaResponses: ai.filter((sample) => sample.status === 429).length,
    busySalonProviderCalls: callsBeforeOtherSalon, otherSalonStatus: otherSalon.status,
    providerTotalsIncludingOtherSalon: provider, databaseOperationsIncludingOtherSalon: aiMetrics,
    rejectionBeforeProvider: ai.filter((sample) => sample.status === 200).length === callsBeforeOtherSalon,
    paidAiCalls: 0,
  });
  report.fixtureCounts = { salons: 2, authAccounts: identities.size, customersPerSalon: 10, ownersPerSalon: 1, staffPerSalon: 2 };
  console.log(JSON.stringify(report, null, 2));
} finally {
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  await testEnv.cleanup();
  await Promise.all(apps.map((app) => deleteApp(app)));
}

async function identityRefresh(uid) {
  const email = identities.get(uid).email;
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password: 'Synthetic-only-972!x', returnSecureToken: true }),
  });
  assert.equal(response.status, 200); identities.get(uid).idToken = (await response.json()).idToken;
}
