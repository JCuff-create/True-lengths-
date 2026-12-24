import type { RequestHandler, Request, Response } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { createHash } from 'node:crypto';
import { campaignRecipients, MARKETING_SEGMENTS, type MarketingSegment } from '../lib/marketing';
import { assistantFailure } from './assistant';
import { AiAccessError, withAiDeadline, AI_MAX_SYSTEM_BYTES, AI_MAX_OUTPUT_TOKENS, type AiAccess } from './aiAccess';
import { MARKETING_INSTRUCTION } from './ai/prompts';
import { sanitizeUntrustedText } from './ai/sanitize';
import type { AiGenerate } from './ai/types';
import type { AiBudget } from './ai/budget';
import { estimateReservationMicros, type AiRuntimeConfig } from './ai/config';
import { verifiedTokenUsage } from './ai/usage';

type OwnerOptions = { db: Firestore; verifyToken: (token: string) => Promise<{ uid: string }> };
class CampaignAccessError extends Error {}
async function marketingOwner(req: Request, res: Response, options: OwnerOptions) {
  const token = req.header('authorization')?.match(/^Bearer (\S+)$/)?.[1];
  if (!token) { res.status(401).json({ error: 'Sign in as the salon owner to use Marketing.' }); return null; }
  let uid: string;
  try { ({ uid } = await options.verifyToken(token)); }
  catch { res.status(401).json({ error: 'Your session expired. Sign in again.' }); return null; }
  const profile = (await options.db.doc(`users/${uid}`).get()).data();
  if (profile?.role !== 'owner' || profile.status !== 'active' || typeof profile.salonId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(profile.salonId)) {
    res.status(403).json({ error: 'Only an active salon owner can use Marketing.' }); return null;
  }
  return { uid, salonId: profile.salonId };
}

export function createMarketingCopyHandler(options: {
  access: AiAccess;
  model: string; generate: AiGenerate | null;
  budget?: AiBudget;
  maxOutputTokens?: number;
  runtime?: Pick<AiRuntimeConfig, 'maxInputTokens' | 'maxOutputTokens' | 'inputUsdPerMillion' | 'outputUsdPerMillion'>;
}): RequestHandler {
  return async (req, res) => {
    try {
      const message = await withAiDeadline(async (signal) => {
        const actor = await options.access.authorize(req.header('authorization'), true, signal);
        const { segment, channel, title } = req.body || {};
        if (!MARKETING_SEGMENTS.includes(segment) || !['in-app', 'instagram', 'sms', 'email'].includes(channel) ||
          typeof title !== 'string' || !title.trim() || title.trim().length > 120) {
          throw new AiAccessError(400, 'INVALID_CAMPAIGN', 'Choose an audience, channel, and campaign goal up to 120 characters.');
        }
        if (!options.generate) throw new AiAccessError(503, 'AI_NOT_CONFIGURED', 'AI copy is not connected. You can still write a campaign or use a template.');
        const maxOutputTokens = options.maxOutputTokens ?? options.runtime?.maxOutputTokens ?? AI_MAX_OUTPUT_TOKENS;
        const contents = JSON.stringify({ audience: segment, channel, campaignGoal: title.trim() });
        await options.access.reserve(actor, Buffer.byteLength(contents, 'utf8') + AI_MAX_SYSTEM_BYTES + maxOutputTokens, signal);
        const reservation = options.budget && options.runtime
          ? await options.budget.reserve(actor, estimateReservationMicros({ ...options.runtime, maxOutputTokens }), signal)
          : undefined;
        signal.throwIfAborted();
        const result = await options.generate({
          model: options.model,
          instructions: MARKETING_INSTRUCTION,
          input: [{ role: 'user', text: contents }],
          maxOutputTokens,
          reasoningEffort: 'low',
          signal,
        });
        signal.throwIfAborted();
        const message = sanitizeUntrustedText((result.text || '').split('SUGGESTED_FOLLOWUPS:')[0], 4000);
        if (!message || message.length > 4000) throw new AiAccessError(502, 'AI_INVALID_RESPONSE', 'AI returned an unusable draft. Your previous draft was kept. Try again or use a template.');
        if (reservation && options.budget) {
          const usage = verifiedTokenUsage(result.usage);
          await options.budget.record(actor, reservation, usage || { inputTokens: 0, outputTokens: 0 });
          if (!usage) console.error('Marketing copy: AI_USAGE_UNRECONCILED');
        }
        return message;
      }, options.access.timeoutMs);
      res.json({ message });
    } catch (error) {
      if (error instanceof AiAccessError) {
        if (error.retryAfter) res.setHeader('Retry-After', error.retryAfter);
        res.status(error.status).json({ error: error.message, code: error.code }); return;
      }
      const failure = assistantFailure(error);
      console.error(`Marketing copy: ${failure.code}`);
      res.status(failure.status).json({ error: failure.message });
    }
  };
}

export function createMarketingHandler(options: {
  db: Firestore;
  verifyToken: (token: string) => Promise<{ uid: string }>;
  preview: boolean;
}): RequestHandler {
  return async (req, res) => {
    try {
      const owner = await marketingOwner(req, res, options);
      if (!owner) return;
      const { uid, salonId } = owner;
      const { campaignId, segment, title, message } = req.body || {};
      if (typeof campaignId !== 'string' || !/^[a-f0-9-]{36}$/i.test(campaignId) ||
        !MARKETING_SEGMENTS.includes(segment) || typeof title !== 'string' || !title.trim() || title.trim().length > 120 ||
        typeof message !== 'string' || !message.trim() || message.trim().length > 4000) {
        res.status(400).json({ error: 'Choose a customer segment, a title up to 120 characters, and a message up to 4,000 characters.' }); return;
      }
      const digest = createHash('sha256').update(JSON.stringify([salonId, segment, title.trim(), message.trim()])).digest('hex');
      const campaignRef = options.db.doc(`marketingCampaigns/${uid}_${campaignId}`);
      // Check the receipt before resolving the audience: a retry must not add newly registered customers.
      const previous = (await campaignRef.get()).data();
      if (!options.preview && previous) {
        if (previous.digest !== digest) { res.status(409).json({ error: 'This campaign was already sent with different content. Start a new campaign.' }); return; }
        res.json({ delivered: previous.delivered, channel: 'in-app', replayed: true }); return;
      }
      const customers = await options.db.collection('users').where('salonId', '==', salonId).where('role', '==', 'customer').where('status', '==', 'active').limit(2001).get();
      if (customers.size > 2000) {
        res.status(400).json({ error: 'This salon has more active customers than Marketing can scan in one request. Nothing was sent.' }); return;
      }
      const needsVisits = !['All Customers', 'VIP Gold Members'].includes(segment);
      const visits = needsVisits ? await options.db.collection('appointments').where('salonId', '==', salonId).where('status', '==', 'completed').limit(5001).get() : null;
      if (visits && visits.size > 5000) {
        res.status(400).json({ error: 'This salon has more completed visits than Marketing can scan in one request. Nothing was sent.' }); return;
      }
      const recipients = campaignRecipients(customers.docs.map((doc) => ({ ...doc.data(), id: doc.id })),
        visits?.docs.map((doc) => doc.data()) || [], salonId, segment as MarketingSegment);
      if (recipients.length > 450) {
        res.status(400).json({ error: 'This audience exceeds 450 customers. Choose a smaller segment; nothing was sent.' }); return;
      }
      if (options.preview) { res.json({ delivered: recipients.length, channel: 'in-app', replayed: false }); return; }
      if (!recipients.length) { res.status(409).json({ error: 'No eligible customers match this segment. Nothing was sent.' }); return; }
      const receipt = await options.db.runTransaction(async (transaction) => {
        const [actorSnapshot, receiptSnapshot, ...recipientSnapshots] = await transaction.getAll(
          options.db.doc(`users/${uid}`), campaignRef, ...recipients.map((recipient) => options.db.doc(`users/${recipient}`)));
        const actor = actorSnapshot.data();
        if (actor?.role !== 'owner' || actor.status !== 'active' || actor.salonId !== salonId ||
            recipientSnapshots.some((snapshot) => snapshot.data()?.salonId !== salonId || snapshot.data()?.role !== 'customer' || snapshot.data()?.status !== 'active')) {
          throw new CampaignAccessError('Sender or recipient membership changed; preview again.');
        }
        const existing = receiptSnapshot.data();
        if (existing) {
          if (existing.digest !== digest) return null;
          return { delivered: existing.delivered, channel: 'in-app', replayed: true };
        }
        const timestamp = new Date().toISOString();
        for (const recipientUid of recipients) {
          const ref = options.db.doc(`users/${recipientUid}/notifications/${campaignId}`);
          transaction.create(ref, { id: campaignId, campaignId, recipientUid, salonId, title: title.trim(),
            message: message.trim(), timestamp, read: false, type: 'general', targetRole: 'customer' });
        }
        transaction.create(campaignRef, { digest, salonId, createdByUid: uid, timestamp, delivered: recipients.length, channel: 'in-app' });
        return { delivered: recipients.length, channel: 'in-app', replayed: false };
      });
      if (!receipt) { res.status(409).json({ error: 'This campaign was already sent with different content. Start a new campaign.' }); return; }
      res.json(receipt);
    } catch (error) {
      if (error instanceof CampaignAccessError) { res.status(403).json({ error: error.message }); return; }
      console.error('Marketing delivery failed');
      res.status(500).json({ error: 'Campaign delivery was not confirmed. Retry the same campaign to avoid duplicates.' });
    }
  };
}
