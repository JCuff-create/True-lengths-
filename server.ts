import express from 'express';
import path from 'path';
import { config as loadEnv } from 'dotenv';
import { createAssistantHandler } from './src/server/assistant';
import { aiRuntimeConfiguration } from './src/server/ai/config';
import { resolveAiRuntime } from './src/server/ai/provider';
import { createSalonKnowledge } from './src/server/ai/knowledge';
import { createSalonResponseCache } from './src/server/ai/cache';
import { createAiBudget } from './src/server/ai/budget';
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
import { createStaffInviteHandlers } from './src/server/staffInvites';
import { assertProductionRuntime, giftCardEmulatorPayEnabled, loopbackEmulatorHost } from './src/server/runtimeConfig';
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
assertProductionRuntime(process.env);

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

const loopbackFirestore = loopbackEmulatorHost(process.env.FIRESTORE_EMULATOR_HOST);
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

const verifyIdToken = (token: string) => adminAuth.verifyIdToken(token, true);
const loyaltyOptions = { db: adminDb, verifyToken: verifyIdToken };
const rateLimit = (route: string, max: number, windowMs = 60_000) =>
  createRateLimit({ route, max, windowMs, verifyToken: verifyIdToken });
app.post('/api/notifications/send', rateLimit('notifications', 30), createNotificationHandler(loyaltyOptions));
app.post('/api/loyalty/redeem', rateLimit('loyalty-redeem', 20), createLoyaltyHandler({ ...loyaltyOptions, operation: 'redeem' }));
app.post('/api/loyalty/appointments/:appointmentId/status', rateLimit('loyalty-status', 30), createLoyaltyHandler({ ...loyaltyOptions, operation: 'status' }));

const emulatorPayEnabled = giftCardEmulatorPayEnabled(process.env);
const giftCardWebhookSecret = process.env.GIFT_CARD_WEBHOOK_SECRET
  || (emulatorPayEnabled ? 'emulator-only-gift-card-webhook' : undefined);
const enrollment = createEnrollmentHandlers(loyaltyOptions);
const giftCards = createGiftCardHandlers({
  ...loyaltyOptions,
  webhookSecret: giftCardWebhookSecret,
  allowEmulatorPay: emulatorPayEnabled,
  purchaseEnabled: emulatorPayEnabled,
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
app.post('/api/enrollment/booking-links', rateLimit('enrollment-link', 10), enrollment.createBookingLink);
app.post('/api/enrollment/customer-invites', rateLimit('enrollment-invite', 10), enrollment.createCustomerInvite);
app.get('/api/enrollment/links/:linkId', rateLimit('enrollment-read', 30), enrollment.readBookingLink);
app.get('/api/public/salons/:salonId', rateLimit('public-salon', 60), enrollment.readPublicSalon);
app.post('/api/enrollment/links/:linkId/revoke', rateLimit('enrollment-revoke', 10), enrollment.revokeEnrollmentLink);
app.post('/api/enrollment/customer', rateLimit('enrollment-customer', 10), enrollment.registerCustomer);
app.get('/api/public/stylists', rateLimit('public-stylists', 60), createPublicStylistHandler(adminDb));
app.get('/api/gift-cards/availability', rateLimit('gift-availability', 30), giftCards.availability);
app.post('/api/gift-cards/checkout', rateLimit('gift-checkout', 10), giftCards.checkout);
app.post('/api/admin/users/:uid/disable', rateLimit('account-disable', 10), accountAccess.disableAccount);
app.post('/api/admin/users/:uid/reactivate', rateLimit('account-reactivate', 10), accountAccess.reactivateAccount);
const staffInvites = createStaffInviteHandlers(loyaltyOptions);
app.post('/api/admin/staff-invites', rateLimit('staff-invite-create', 10), staffInvites.createInvite);
app.post('/api/admin/staff-invites/:inviteId/revoke', rateLimit('staff-invite-revoke', 10), staffInvites.revokeInvite);
app.post('/api/admin/staff-invites/:inviteId/reissue', rateLimit('staff-invite-reissue', 10), staffInvites.reissueInvite);
app.post('/api/gift-cards/webhook', rateLimit('gift-webhook', 30), giftCards.webhook);
app.post('/api/gift-cards/emulator-pay', rateLimit('gift-emulator-pay', 10), giftCards.emulatorPay);
app.post('/api/gift-cards/promotional', rateLimit('gift-promo', 10), giftCards.promotional);
app.post('/api/gift-cards/redeem', rateLimit('gift-redeem', 20), giftCards.redeem);
app.post('/api/gift-cards/adjust', rateLimit('gift-adjust', 10), giftCards.adjust);
const appointments = createAppointmentHandlers(loyaltyOptions);
app.post('/api/appointments', rateLimit('appointments-book', 20), appointments.book);
app.post('/api/appointments/:appointmentId', rateLimit('appointments-update', 20), appointments.update);

for (const action of ['preview', 'send'] as const) {
  app.post(`/api/marketing/${action}`, rateLimit(`marketing-${action}`, 10), createMarketingHandler({
    db: adminDb, verifyToken: verifyIdToken, preview: action === 'preview',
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
  rateLimit('avatar', 10),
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
  rateLimit('avatar-read', 60),
  createAvatarReadHandler({
    db: adminDb,
    verifyToken: verifyIdToken,
    readPrivateAvatar: (uid) => readStoredAvatar(privateAvatarPath(uid)),
    readPublicStylistAvatar: (uid) => readStoredAvatar(publicStylistAvatarPath(uid)),
  })
);

// Permanent removal must run on the trusted server: client SDKs cannot delete
// another Firebase Authentication user. Historical appointments are retained.
app.post('/api/admin/stylists/permanent-remove', rateLimit('stylist-remove', 5), async (req, res) => {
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
const aiRuntimeConfig = aiRuntimeConfiguration(process.env);
const aiAccess = createAiAccess({ db: adminDb, verifyToken: verifyIdToken, limits: aiLimits(process.env) });
const aiKnowledge = createSalonKnowledge(adminDb);
const aiCache = createSalonResponseCache(adminDb, aiRuntimeConfig.cacheTtlSeconds);
const aiBudget = createAiBudget({ db: adminDb, config: aiRuntimeConfig });
let assistantOptions = {
  model: aiRuntimeConfig.provider === 'openai' ? aiRuntimeConfig.openaiModel : aiRuntimeConfig.geminiModel,
  generate: null as Awaited<ReturnType<typeof resolveAiRuntime>>['active']['generate'],
  access: aiAccess,
  knowledge: aiKnowledge,
  cache: aiCache,
  budget: aiBudget,
  reasoningEffort: aiRuntimeConfig.reasoningEffort,
  maxOutputTokens: aiRuntimeConfig.maxOutputTokens,
  maxInputTokens: aiRuntimeConfig.maxInputTokens,
  maxHistoryMessages: aiRuntimeConfig.maxHistoryMessages,
  runtime: aiRuntimeConfig,
};
app.post('/api/ai/customer-assistant', (req, res, next) => createAssistantHandler('customer', assistantOptions)(req, res, next));
app.post('/api/ai/owner-assistant', (req, res, next) => createAssistantHandler('owner', assistantOptions)(req, res, next));
app.post('/api/marketing/copy', (req, res, next) => createMarketingCopyHandler({
  access: aiAccess, model: assistantOptions.model, generate: assistantOptions.generate, budget: aiBudget, runtime: aiRuntimeConfig, maxOutputTokens: assistantOptions.maxOutputTokens,
})(req, res, next));

// Healthcheck API
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', salon: 'True Lengths Salon OS', version: '1.0.0' });
});

// Vite Middleware for development / static server for production
async function startServer() {
  try {
    const resolved = await resolveAiRuntime(aiRuntimeConfig);
    assistantOptions = {
      ...assistantOptions,
      model: resolved.active.model,
      generate: resolved.active.generate,
    };
  } catch {
    console.error('AI provider: AI_NOT_CONFIGURED');
  }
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
