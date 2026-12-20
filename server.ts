import express from 'express';
import path from 'path';
import { config as loadEnv } from 'dotenv';
import { assistantConfiguration, createAssistantHandler } from './src/server/assistant';
import { GoogleGenAI, type GenerateContentParameters } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import { applicationDefault, getApps as getAdminApps, initializeApp as initializeAdminApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore as getAdminFirestore } from 'firebase-admin/firestore';
import { getStorage as getAdminStorage } from 'firebase-admin/storage';
import firebaseConfigJson from './firebase-applet-config.json';
import { canUploadAvatar } from './src/server/avatarAuthorization';
import { avatarBytesMatchDeclaredType } from './src/server/avatarImage';
import { createRateLimit, useDistributedRateLimitStore } from './src/server/rateLimit';
import { createMarketingHandler, createMarketingCopyHandler } from './src/server/marketing';
import { createAiAccess, aiLimits } from './src/server/aiAccess';
import { createLoyaltyHandler } from './src/server/loyalty';
import { createNotificationHandler } from './src/server/notifications';
import { createEnrollmentHandlers } from './src/server/enrollment';
import { createGiftCardHandlers } from './src/server/giftCards';
import { createPublicStylistHandler } from './src/server/publicStylists';
import { createAppointmentHandlers } from './src/server/appointments';
import { assertActiveSession, createAccountAccessHandlers } from './src/server/accountAccess';
import {
  createAvatarReadHandler,
  privateAvatarApiUrl,
  privateAvatarPath,
  publicStylistAvatarPath,
  storageMediaUrl,
} from './src/server/avatarAccess';

// Runtime-injected values take precedence; Cursor/local development can use either file.
loadEnv({ path: ['.env.local', '.env'], quiet: true });

const app = express();
app.set('trust proxy', 1);
// Cloud Run injects PORT (typically 8080). Local / AI Studio default to 3000.
const PORT = Number(process.env.PORT) || 3000;
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const ALLOWED_AVATAR_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ACCOUNT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

app.use(express.json({
  limit: '100kb',
  verify: (req, _res, buf) => {
    (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
  },
}));

const loopbackFirestore = /^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '');
const adminApp = getAdminApps().length
  ? getAdminApps()[0]
  : initializeAdminApp(loopbackFirestore
    ? {
        projectId: process.env.GCLOUD_PROJECT || 'demo-truelengths-e2e',
        storageBucket: firebaseConfigJson.storageBucket,
      }
    : {
        credential: applicationDefault(),
        projectId: firebaseConfigJson.projectId,
        storageBucket: firebaseConfigJson.storageBucket,
      });
const adminAuth = getAdminAuth(adminApp);
const adminDb = firebaseConfigJson.firestoreDatabaseId
  ? getAdminFirestore(adminApp, firebaseConfigJson.firestoreDatabaseId)
  : getAdminFirestore(adminApp);
const adminBucket = getAdminStorage(adminApp).bucket(firebaseConfigJson.storageBucket);
useDistributedRateLimitStore(adminDb);

const loyaltyOptions = { db: adminDb, verifyToken: (token: string) => adminAuth.verifyIdToken(token, true) };
app.post('/api/notifications/send', createRateLimit({ route: 'notifications', max: 30, windowMs: 60_000 }), createNotificationHandler(loyaltyOptions));
app.post('/api/loyalty/redeem', createRateLimit({ route: 'loyalty-redeem', max: 20, windowMs: 60_000 }), createLoyaltyHandler({ ...loyaltyOptions, operation: 'redeem' }));
app.post('/api/loyalty/appointments/:appointmentId/status', createRateLimit({ route: 'loyalty-status', max: 30, windowMs: 60_000 }), createLoyaltyHandler({ ...loyaltyOptions, operation: 'status' }));

const loopbackEmulator = /^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '');
const giftCardWebhookSecret = process.env.GIFT_CARD_WEBHOOK_SECRET
  || (loopbackEmulator ? 'emulator-only-gift-card-webhook' : undefined);
const enrollment = createEnrollmentHandlers(loyaltyOptions);
const giftCards = createGiftCardHandlers({
  ...loyaltyOptions,
  webhookSecret: giftCardWebhookSecret,
  allowEmulatorPay: loopbackEmulator,
  purchaseEnabled: loopbackEmulator,
});
const accountAccess = createAccountAccessHandlers({
  db: adminDb,
  auth: adminAuth,
  verifyToken: (token) => adminAuth.verifyIdToken(token, true),
  onDisabled: async (uid, role) => {
    if (role === 'stylist') {
      await adminBucket.file(publicStylistAvatarPath(uid)).delete({ ignoreNotFound: true });
    }
  },
  onReactivated: async (uid, role) => {
    if (role !== 'stylist') return;
    const source = adminBucket.file(privateAvatarPath(uid));
    const [exists] = await source.exists();
    if (exists) await source.copy(adminBucket.file(publicStylistAvatarPath(uid)));
  },
});
app.post('/api/enrollment/booking-links', createRateLimit({ route: 'enrollment-link', max: 10, windowMs: 60_000 }), enrollment.createBookingLink);
app.post('/api/enrollment/customer-invites', createRateLimit({ route: 'enrollment-invite', max: 10, windowMs: 60_000 }), enrollment.createCustomerInvite);
app.get('/api/enrollment/links/:linkId', createRateLimit({ route: 'enrollment-read', max: 30, windowMs: 60_000 }), enrollment.readBookingLink);
app.post('/api/enrollment/customer', createRateLimit({ route: 'enrollment-customer', max: 10, windowMs: 60_000 }), enrollment.registerCustomer);
app.get('/api/public/stylists', createRateLimit({ route: 'public-stylists', max: 60, windowMs: 60_000 }), createPublicStylistHandler(adminDb));
app.get('/api/gift-cards/availability', createRateLimit({ route: 'gift-availability', max: 30, windowMs: 60_000 }), giftCards.availability);
app.post('/api/gift-cards/checkout', createRateLimit({ route: 'gift-checkout', max: 10, windowMs: 60_000 }), giftCards.checkout);
app.post('/api/admin/users/:uid/disable', createRateLimit({ route: 'account-disable', max: 10, windowMs: 60_000 }), accountAccess.disableAccount);
app.post('/api/admin/users/:uid/reactivate', createRateLimit({ route: 'account-reactivate', max: 10, windowMs: 60_000 }), accountAccess.reactivateAccount);
app.post('/api/gift-cards/webhook', createRateLimit({ route: 'gift-webhook', max: 30, windowMs: 60_000 }), giftCards.webhook);
app.post('/api/gift-cards/emulator-pay', createRateLimit({ route: 'gift-emulator-pay', max: 10, windowMs: 60_000 }), giftCards.emulatorPay);
app.post('/api/gift-cards/promotional', createRateLimit({ route: 'gift-promo', max: 10, windowMs: 60_000 }), giftCards.promotional);
app.post('/api/gift-cards/redeem', createRateLimit({ route: 'gift-redeem', max: 20, windowMs: 60_000 }), giftCards.redeem);
app.post('/api/gift-cards/adjust', createRateLimit({ route: 'gift-adjust', max: 10, windowMs: 60_000 }), giftCards.adjust);
const appointments = createAppointmentHandlers(loyaltyOptions);
app.post('/api/appointments', createRateLimit({ route: 'appointments-book', max: 20, windowMs: 60_000 }), appointments.book);

for (const action of ['preview', 'send'] as const) {
  app.post(`/api/marketing/${action}`, createRateLimit({ route: `marketing-${action}`, max: 10, windowMs: 60_000 }), createMarketingHandler({
    db: adminDb, verifyToken: (token) => adminAuth.verifyIdToken(token, true), preview: action === 'preview',
  }));
}

function bearerToken(authorizationHeader?: string) {
  if (!authorizationHeader?.startsWith('Bearer ')) return null;
  return authorizationHeader.slice('Bearer '.length).trim();
}

// Storage Security Rules can consult only the default Firestore database. This
// app keeps account roles in a named database, so managed avatar uploads must
// be authorized here and written with the Admin SDK.
app.post(
  '/api/users/:targetUid/avatar',
  createRateLimit({ route: 'avatar', max: 10, windowMs: 60_000 }),
  express.raw({ type: '*/*', limit: MAX_AVATAR_BYTES + 1 }),
  async (req, res) => {
    try {
      const token = bearerToken(req.header('authorization'));
      if (!token) return res.status(401).json({ error: 'Sign in again before uploading a profile picture.' });

      const contentType = String(req.header('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!ALLOWED_AVATAR_TYPES.has(contentType)) {
        return res.status(415).json({ error: 'Choose a JPG, PNG, or WebP image.' });
      }

      const image = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!image.length) return res.status(400).json({ error: 'The selected image is empty.' });
      if (image.length > MAX_AVATAR_BYTES) {
        return res.status(413).json({ error: 'Profile pictures must be 5 MB or smaller.' });
      }
      if (!avatarBytesMatchDeclaredType(image, contentType)) {
        return res.status(415).json({ error: 'Choose a JPG, PNG, or WebP image.' });
      }

      const decoded = await adminAuth.verifyIdToken(token, true);
      const session = await assertActiveSession(adminDb, adminAuth, decoded.uid);
      if (session.ok === false) return res.status(session.status).json({ error: session.error });
      const targetUid = String(req.params.targetUid || '').trim();
      if (!ACCOUNT_ID_PATTERN.test(decoded.uid) || !ACCOUNT_ID_PATTERN.test(targetUid)) {
        return res.status(400).json({ error: 'A valid profile is required.' });
      }

      const [actorSnapshot, targetSnapshot] = await Promise.all([
        adminDb.doc(`users/${decoded.uid}`).get(),
        decoded.uid === targetUid ? Promise.resolve(null) : adminDb.doc(`users/${targetUid}`).get(),
      ]);
      const actor = actorSnapshot.data();
      const target = targetSnapshot ? targetSnapshot.data() : actor;

      if (!canUploadAvatar(decoded.uid, targetUid, actor, target)) {
        return res.status(403).json({ error: 'You do not have permission to update this profile picture.' });
      }

      const objectPath = privateAvatarPath(targetUid);
      await adminBucket.file(objectPath).save(image, {
        resumable: false,
        metadata: {
          contentType,
          cacheControl: 'private,max-age=60',
        },
      });
      const targetIsPublicStylist = target?.role === 'stylist' && target?.status === 'active';
      if (targetIsPublicStylist) {
        await adminBucket.file(publicStylistAvatarPath(targetUid)).save(image, {
          resumable: false,
          metadata: { contentType, cacheControl: 'public,max-age=300' },
        });
      }
      const avatar = targetIsPublicStylist
        ? storageMediaUrl(adminBucket.name, publicStylistAvatarPath(targetUid), process.env.FIREBASE_STORAGE_EMULATOR_HOST)
        : privateAvatarApiUrl(req, targetUid, process.env);
      return res.json({ ok: true, avatar });
    } catch (error: any) {
      console.error('Avatar upload failed');
      if (error?.code?.startsWith?.('auth/')) {
        return res.status(401).json({ error: 'Your session expired. Sign in again and retry.' });
      }
      return res.status(500).json({ error: 'Profile picture upload failed. Please retry.' });
    }
  }
);

async function readStoredAvatar(objectPath: string) {
  const file = adminBucket.file(objectPath);
  const [exists] = await file.exists();
  if (!exists) return null;
  const [bytes] = await file.download();
  const [metadata] = await file.getMetadata();
  return { bytes, contentType: String(metadata.contentType || 'image/jpeg') };
}

app.get(
  '/api/avatars/:uid',
  createRateLimit({ route: 'avatar-read', max: 60, windowMs: 60_000 }),
  createAvatarReadHandler({
    db: adminDb,
    verifyToken: (token) => adminAuth.verifyIdToken(token, true),
    readPrivateAvatar: (uid) => readStoredAvatar(privateAvatarPath(uid)),
    readPublicStylistAvatar: (uid) => readStoredAvatar(publicStylistAvatarPath(uid)),
  })
);

// Permanent removal must run on the trusted server: client SDKs cannot delete
// another Firebase Authentication user. Historical appointments are retained.
app.post('/api/admin/stylists/permanent-remove', createRateLimit({ route: 'stylist-remove', max: 5, windowMs: 60_000 }), async (req, res) => {
  try {
    const token = bearerToken(req.header('authorization'));
    if (!token) return res.status(401).json({ error: 'Owner authentication is required.' });

    const decoded = await adminAuth.verifyIdToken(token, true);
    const ownerSnapshot = await adminDb.doc(`users/${decoded.uid}`).get();
    const owner = ownerSnapshot.data();
    if (!ownerSnapshot.exists || owner?.role !== 'owner' || owner?.status !== 'active') {
      return res.status(403).json({ error: 'Only an active salon owner can remove a stylist.' });
    }

    const targetUid = String(req.body?.targetUid || '').trim();
    const confirmationEmail = String(req.body?.confirmationEmail || '').trim().toLowerCase();
    if (!ACCOUNT_ID_PATTERN.test(targetUid) || targetUid === decoded.uid) {
      return res.status(400).json({ error: 'A valid stylist account is required.' });
    }

    const targetRef = adminDb.doc(`users/${targetUid}`);
    const targetSnapshot = await targetRef.get();
    const target = targetSnapshot.data();
    if (!targetSnapshot.exists || target?.role !== 'stylist') {
      return res.status(404).json({ error: 'Stylist profile not found.' });
    }
    const ownerSalonId = typeof owner.salonId === 'string' ? owner.salonId.trim() : '';
    const targetSalonId = typeof target.salonId === 'string' ? target.salonId.trim() : '';
    if (!ACCOUNT_ID_PATTERN.test(ownerSalonId) || ownerSalonId !== targetSalonId) {
      return res.status(403).json({ error: 'This stylist belongs to a different salon.' });
    }
    if (confirmationEmail !== String(target.email || '').trim().toLowerCase()) {
      return res.status(400).json({ error: 'The confirmation email does not match this stylist.' });
    }

    // Close access and booking visibility before deleting Authentication.
    const safetyBatch = adminDb.batch();
    safetyBatch.update(targetRef, {
      status: 'disabled',
      updatedAt: FieldValue.serverTimestamp(),
    });
    safetyBatch.set(adminDb.doc(`stylists/${targetUid}`), {
      active: false,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    await safetyBatch.commit();

    try {
      await adminAuth.updateUser(targetUid, { disabled: true });
      await adminAuth.revokeRefreshTokens(targetUid);
      await adminAuth.deleteUser(targetUid);
    } catch (error: any) {
      // Make retries safe if Auth deletion succeeded but Firestore cleanup did not.
      if (error?.code !== 'auth/user-not-found') throw error;
    }

    const inviteSnapshots = await adminDb
      .collection('staffInvites')
      .where('email', '==', String(target.email || '').trim().toLowerCase())
      .where('salonId', '==', ownerSalonId)
      .limit(50)
      .get();
    const cleanupBatch = adminDb.batch();
    cleanupBatch.delete(targetRef);
    cleanupBatch.delete(adminDb.doc(`stylists/${targetUid}`));
    cleanupBatch.delete(adminDb.doc(`publicStylists/${targetUid}`));
    inviteSnapshots.docs.forEach((invite) => cleanupBatch.delete(invite.ref));
    await cleanupBatch.commit();

    return res.json({
      ok: true,
      removedUid: targetUid,
      preservedAppointmentHistory: true,
    });
  } catch (error: any) {
    console.error('Permanent stylist removal failed');
    return res.status(500).json({ error: 'Permanent removal failed. The stylist was left disabled for safety.' });
  }
});

// Both assistants use the same configured provider and error contract.
const aiConfig = assistantConfiguration(process.env);
const aiClient = aiConfig.apiKey ? new GoogleGenAI({
  apiKey: aiConfig.apiKey,
  httpOptions: { timeout: 25000, retryOptions: { attempts: 1 } },
}) : null;
const assistantOptions = {
  model: aiConfig.model,
  generate: aiClient ? (request: GenerateContentParameters) => aiClient.models.generateContent(request) : null,
};
const aiAccess = createAiAccess({ db: adminDb, verifyToken: (token) => adminAuth.verifyIdToken(token, true), limits: aiLimits(process.env) });
app.post('/api/ai/customer-assistant', createAssistantHandler('customer', { ...assistantOptions, access: aiAccess }));
app.post('/api/ai/owner-assistant', createAssistantHandler('owner', { ...assistantOptions, access: aiAccess }));
app.post('/api/marketing/copy', createMarketingCopyHandler({
  access: aiAccess, ...assistantOptions,
}));

// Healthcheck API
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', salon: 'True Lengths Salon OS', version: '1.0.0' });
});

// Vite Middleware for development / static server for production
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`True Lengths Salon OS server running at http://0.0.0.0:${PORT}`);
  });
}

startServer();
