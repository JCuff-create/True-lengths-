import type { RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue } from 'firebase-admin/firestore';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { centsToDollars, dollarsToCents, parseNonNegativeCents, parsePositiveCents } from './money';

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const IDEMPOTENCY = /^[A-Za-z0-9_-]{8,128}$/;
const AMOUNTS = new Set([50, 100, 150, 250]);
const CURRENCY = 'USD';

type Options = {
  db: Firestore;
  verifyToken: (token: string) => Promise<{ uid: string }>;
  webhookSecret?: string;
  allowEmulatorPay?: boolean;
  purchaseEnabled?: boolean;
};

function bearer(header?: string) {
  return header?.match(/^Bearer (\S+)$/)?.[1] || null;
}

function giftCardCode() {
  return `TL-${randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
}

export function signGiftCardWebhook(secret: string, rawBody: string | Buffer) {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

export function verifyGiftCardWebhook(secret: string, rawBody: string | Buffer, signature: string | undefined) {
  if (!secret || !signature || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = Buffer.from(signGiftCardWebhook(secret, rawBody), 'hex');
  const received = Buffer.from(signature, 'hex');
  return expected.length === received.length && timingSafeEqual(expected, received);
}

async function activeProfile(options: Options, uid: string) {
  return (await options.db.doc(`users/${uid}`).get()).data();
}

async function issueGiftCard(options: Options, input: {
  salonId: string;
  amount: number;
  createdByUid: string;
  recipientName: string;
  senderName: string;
  paymentId: string;
  source: 'payment' | 'promotional';
}) {
  const cardId = `gc-${randomUUID()}`;
  const code = giftCardCode();
  await options.db.doc(`giftCards/${cardId}`).set({
    id: cardId,
    code,
    initialBalance: input.amount,
    currentBalance: input.amount,
    recipientName: input.recipientName,
    recipientEmail: '',
    senderName: input.senderName,
    purchaseDate: new Date().toISOString().slice(0, 10),
    createdByUid: input.createdByUid,
    salonId: input.salonId,
    paymentId: input.paymentId,
    source: input.source,
    status: 'active',
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  return { cardId, code };
}

export function createGiftCardHandlers(options: Options) {
  const availability: RequestHandler = async (_req, res) => {
    const purchaseEnabled = Boolean(options.purchaseEnabled && options.allowEmulatorPay);
    return res.json({
      purchaseEnabled,
      reason: purchaseEnabled
        ? 'Emulator checkout is available for local testing only.'
        : 'Gift card purchasing is disabled until a payment processor is integrated.',
    });
  };

  const checkout: RequestHandler = async (req, res) => {
    if (!options.purchaseEnabled || !options.allowEmulatorPay) {
      return res.status(503).json({ error: 'Gift card purchasing is disabled until a payment processor is integrated.' });
    }
    const token = bearer(req.header('authorization'));
    if (!token) return res.status(401).json({ error: 'Sign in to purchase a gift card.' });
    let uid: string;
    try { ({ uid } = await options.verifyToken(token)); }
    catch { return res.status(401).json({ error: 'Your session expired. Sign in again.' }); }
    const profile = await activeProfile(options, uid);
    if (profile?.role !== 'customer' || profile.status !== 'active' || typeof profile.salonId !== 'string' || !ID.test(profile.salonId)) {
      return res.status(403).json({ error: 'An active salon customer account is required.' });
    }
    const amount = Number(req.body?.amount);
    const recipientName = String(req.body?.recipientName || '').trim();
    const currency = String(req.body?.currency || CURRENCY).toUpperCase();
    if (!AMOUNTS.has(amount) || currency !== CURRENCY || !recipientName || recipientName.length > 120) {
      return res.status(400).json({ error: 'Choose a $50, $100, $150, or $250 gift card in USD and a recipient name.' });
    }
    if (req.body?.salonId != null) return res.status(400).json({ error: 'Salon ownership is resolved by the server.' });
    const checkoutId = randomUUID();
    await options.db.doc(`giftCardPayments/${checkoutId}`).set({
      checkoutId,
      salonId: profile.salonId,
      customerUid: uid,
      amount,
      currency: CURRENCY,
      recipientName,
      senderName: String(profile.name || 'Customer'),
      status: 'pending',
      createdAt: FieldValue.serverTimestamp(),
    });
    return res.json({
      checkoutId,
      amount,
      currency: CURRENCY,
      salonId: profile.salonId,
      paymentRequired: true,
      emulatorPayAvailable: Boolean(options.allowEmulatorPay && options.webhookSecret),
    });
  };

  const confirmPaidCheckout = async (payload: Record<string, unknown>) => {
    const checkoutId = String(payload.checkoutId || '');
    const transactionId = String(payload.transactionId || '');
    const amount = Number(payload.amount);
    const currency = String(payload.currency || '').toUpperCase();
    const salonId = String(payload.salonId || '');
    if (!ID.test(checkoutId) || !ID.test(transactionId) || !AMOUNTS.has(amount) || currency !== CURRENCY || !ID.test(salonId) || payload.status !== 'paid') {
      throw Object.assign(new Error('Payment confirmation is incomplete.'), { status: 400 });
    }
    return options.db.runTransaction(async (transaction) => {
      const paymentRef = options.db.doc(`giftCardPayments/${checkoutId}`);
      const uniqueRef = options.db.doc(`giftCardTransactions/${transactionId}`);
      const [paymentSnap, uniqueSnap] = await Promise.all([transaction.get(paymentRef), transaction.get(uniqueRef)]);
      const payment = paymentSnap.data();
      if (uniqueSnap.exists) {
        const existing = uniqueSnap.data();
        if (existing?.checkoutId !== checkoutId) throw Object.assign(new Error('This payment transaction was already used.'), { status: 409 });
        return { replayed: true, cardId: existing.cardId, code: existing.code };
      }
      if (!paymentSnap.exists || payment?.status !== 'pending') throw Object.assign(new Error('This checkout is not awaiting payment.'), { status: 409 });
      if (payment.amount !== amount || payment.currency !== currency || payment.salonId !== salonId) {
        throw Object.assign(new Error('Payment amount, currency, or salon does not match the checkout.'), { status: 409 });
      }
      const cardId = `gc-${randomUUID()}`;
      const code = giftCardCode();
      transaction.set(options.db.doc(`giftCards/${cardId}`), {
        id: cardId,
        code,
        initialBalance: amount,
        currentBalance: amount,
        recipientName: payment.recipientName,
        recipientEmail: '',
        senderName: payment.senderName,
        purchaseDate: new Date().toISOString().slice(0, 10),
        createdByUid: payment.customerUid,
        salonId,
        paymentId: checkoutId,
        transactionId,
        source: 'payment',
        status: 'active',
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      transaction.update(paymentRef, { status: 'paid', transactionId, cardId, updatedAt: FieldValue.serverTimestamp() });
      transaction.set(uniqueRef, { transactionId, checkoutId, cardId, code, salonId, amount, currency });
      return { replayed: false, cardId, code };
    });
  };

  const webhook: RequestHandler = async (req, res) => {
    if (!options.webhookSecret) return res.status(503).json({ error: 'Gift card payment confirmation is not configured.' });
    const rawBody = (req as { rawBody?: Buffer }).rawBody || Buffer.from(JSON.stringify(req.body || {}));
    if (!verifyGiftCardWebhook(options.webhookSecret, rawBody, req.header('x-giftcard-signature'))) {
      return res.status(401).json({ error: 'Payment webhook signature is invalid.' });
    }
    try {
      const issued = await confirmPaidCheckout(req.body || {});
      return res.json({ ok: true, ...issued });
    } catch (error: any) {
      return res.status(error.status || 500).json({ error: error.message || 'Gift card issuance failed.' });
    }
  };

  const emulatorPay: RequestHandler = async (req, res) => {
    if (!options.allowEmulatorPay || !options.webhookSecret) {
      return res.status(403).json({ error: 'Local payment simulation is available only on the emulator.' });
    }
    const token = bearer(req.header('authorization'));
    if (!token) return res.status(401).json({ error: 'Sign in to complete a gift card payment.' });
    let uid: string;
    try { ({ uid } = await options.verifyToken(token)); }
    catch { return res.status(401).json({ error: 'Your session expired. Sign in again.' }); }
    const checkoutId = String(req.body?.checkoutId || '');
    const payment = (await options.db.doc(`giftCardPayments/${checkoutId}`).get()).data();
    if (!payment || payment.customerUid !== uid || payment.status !== 'pending') {
      return res.status(404).json({ error: 'Pending checkout not found.' });
    }
    try {
      const issued = await confirmPaidCheckout({
        checkoutId,
        transactionId: `emu-${randomUUID()}`,
        amount: payment.amount,
        currency: payment.currency,
        salonId: payment.salonId,
        status: 'paid',
      });
      return res.json({ ok: true, ...issued });
    } catch (error: any) {
      return res.status(error.status || 500).json({ error: error.message || 'Gift card issuance failed.' });
    }
  };

  const promotional: RequestHandler = async (req, res) => {
    const token = bearer(req.header('authorization'));
    if (!token) return res.status(401).json({ error: 'Sign in as the salon owner to issue a promotional gift card.' });
    let uid: string;
    try { ({ uid } = await options.verifyToken(token)); }
    catch { return res.status(401).json({ error: 'Your session expired. Sign in again.' }); }
    const owner = await activeProfile(options, uid);
    if (owner?.role !== 'owner' || owner.status !== 'active' || typeof owner.salonId !== 'string' || !ID.test(owner.salonId)) {
      return res.status(403).json({ error: 'Only an active salon owner can issue a promotional gift card.' });
    }
    const amount = Number(req.body?.amount);
    const recipientName = String(req.body?.recipientName || '').trim();
    const reason = String(req.body?.reason || '').trim();
    if (!AMOUNTS.has(amount) || !recipientName || recipientName.length > 120 || !reason || reason.length > 200) {
      return res.status(400).json({ error: 'Promotional gift cards need an allowed amount, recipient, and reason.' });
    }
    if (req.body?.salonId != null && req.body.salonId !== owner.salonId) {
      return res.status(403).json({ error: 'Promotional gift cards stay inside the owner salon.' });
    }
    const auditId = randomUUID();
    const issued = await issueGiftCard(options, {
      salonId: owner.salonId,
      amount,
      createdByUid: uid,
      recipientName,
      senderName: String(owner.name || 'Owner'),
      paymentId: `promo-${auditId}`,
      source: 'promotional',
    });
    await options.db.doc(`giftCardAudit/${auditId}`).set({
      auditId,
      salonId: owner.salonId,
      actorUid: uid,
      action: 'promotional_issue',
      amount,
      recipientName,
      reason,
      cardId: issued.cardId,
      createdAt: FieldValue.serverTimestamp(),
    });
    return res.json({ ok: true, ...issued });
  };

  const redeem: RequestHandler = async (req, res) => {
    const token = bearer(req.header('authorization'));
    if (!token) return res.status(401).json({ error: 'Sign in to redeem a gift card.' });
    let uid: string;
    try { ({ uid } = await options.verifyToken(token)); }
    catch { return res.status(401).json({ error: 'Your session expired. Sign in again.' }); }
    const actor = await activeProfile(options, uid);
    if (!actor || actor.status !== 'active' || !['owner', 'stylist'].includes(actor.role) || typeof actor.salonId !== 'string' || !ID.test(actor.salonId)) {
      return res.status(403).json({ error: 'Only active salon staff can redeem a gift card.' });
    }
    const cardId = String(req.body?.cardId || '').trim();
    const amountCents = parsePositiveCents(req.body?.amount);
    const idempotencyKey = String(req.body?.idempotencyKey || req.header('idempotency-key') || '').trim();
    if (!ID.test(cardId) || amountCents == null) {
      return res.status(400).json({ error: 'A gift card and a positive whole-cent redemption amount are required.' });
    }
    const amount = centsToDollars(amountCents);
    if (!IDEMPOTENCY.test(idempotencyKey)) {
      return res.status(400).json({ error: 'A valid redemption idempotency key is required.' });
    }
    if (req.body?.salonId != null) return res.status(400).json({ error: 'Salon ownership is resolved by the server.' });
    try {
      const result = await options.db.runTransaction(async (transaction) => {
        const cardRef = options.db.doc(`giftCards/${cardId}`);
        const keyedId = createHash('sha256').update(`${cardId}:${uid}:${idempotencyKey}`).digest('hex');
        const keyedRef = options.db.doc(`giftCardRedemptions/${keyedId}`);
        const [cardSnap, keyedSnap] = await Promise.all([
          transaction.get(cardRef),
          transaction.get(keyedRef),
        ]);
        const card = cardSnap.data();
        if (!cardSnap.exists || card?.salonId !== actor.salonId) {
          throw Object.assign(new Error('Gift card not found in this salon.'), { status: 404 });
        }
        if (keyedSnap.exists) {
          const existing = keyedSnap.data() || {};
          const existingCents = typeof existing.amountCents === 'number' ? existing.amountCents : dollarsToCents(existing.amount);
          if (existing.cardId !== cardId || existing.actorUid !== uid || existingCents !== amountCents) {
            throw Object.assign(new Error('This redemption idempotency key was already used for a different request.'), { status: 409 });
          }
          return {
            redemptionId: existing.redemptionId,
            cardId,
            previousBalance: existing.previousBalance,
            currentBalance: existing.nextBalance,
            replayed: true,
          };
        }
        const currentCents = dollarsToCents(card.currentBalance);
        if (currentCents == null || amountCents > currentCents) {
          throw Object.assign(new Error('This gift card does not have enough remaining balance.'), { status: 409 });
        }
        const nextCents = currentCents - amountCents;
        const currentBalance = centsToDollars(currentCents);
        const nextBalance = centsToDollars(nextCents);
        const redemptionId = keyedId;
        transaction.update(cardRef, {
          currentBalance: nextBalance,
          currentBalanceCents: nextCents,
          lastRedemption: {
            redemptionId,
            actorUid: uid,
            amount,
            amountCents,
            previousBalance: currentBalance,
            previousBalanceCents: currentCents,
            nextBalance,
            nextBalanceCents: nextCents,
            at: Date.now(),
          },
          updatedAt: FieldValue.serverTimestamp(),
        });
        transaction.create(keyedRef, {
          redemptionId,
          cardId,
          salonId: actor.salonId,
          actorUid: uid,
          amount,
          amountCents,
          previousBalance: currentBalance,
          previousBalanceCents: currentCents,
          nextBalance,
          nextBalanceCents: nextCents,
          idempotencyKey,
          createdAt: FieldValue.serverTimestamp(),
        });
        return { redemptionId, cardId, previousBalance: currentBalance, currentBalance: nextBalance, replayed: false };
      });
      return res.json({ ok: true, ...result });
    } catch (error: any) {
      return res.status(error.status || 500).json({ error: error.message || 'Gift card redemption failed.' });
    }
  };

  const adjust: RequestHandler = async (req, res) => {
    const token = bearer(req.header('authorization'));
    if (!token) return res.status(401).json({ error: 'Sign in as the salon owner to adjust a gift card.' });
    let uid: string;
    try { ({ uid } = await options.verifyToken(token)); }
    catch { return res.status(401).json({ error: 'Your session expired. Sign in again.' }); }
    const owner = await activeProfile(options, uid);
    if (owner?.role !== 'owner' || owner.status !== 'active' || typeof owner.salonId !== 'string' || !ID.test(owner.salonId)) {
      return res.status(403).json({ error: 'Only an active salon owner can adjust a gift card.' });
    }
    const cardId = String(req.body?.cardId || '').trim();
    const nextCents = parseNonNegativeCents(req.body?.currentBalance);
    const reason = String(req.body?.reason || '').trim();
    if (!ID.test(cardId) || nextCents == null || !reason || reason.length > 200) {
      return res.status(400).json({ error: 'An audited gift card adjustment needs a card, whole-cent balance, and reason.' });
    }
    const nextBalance = centsToDollars(nextCents);
    if (req.body?.salonId != null) return res.status(400).json({ error: 'Salon ownership is resolved by the server.' });
    try {
      const result = await options.db.runTransaction(async (transaction) => {
        const cardRef = options.db.doc(`giftCards/${cardId}`);
        const cardSnap = await transaction.get(cardRef);
        const card = cardSnap.data();
        if (!cardSnap.exists || card?.salonId !== owner.salonId) {
          throw Object.assign(new Error('Gift card not found in this salon.'), { status: 404 });
        }
        const initialCents = dollarsToCents(card.initialBalance);
        const previousCents = dollarsToCents(card.currentBalance);
        if (initialCents == null || nextCents > initialCents) {
          throw Object.assign(new Error('Gift card balances cannot exceed the issued amount.'), { status: 409 });
        }
        if (previousCents == null || nextCents > previousCents) {
          throw Object.assign(new Error('Gift card adjustments cannot increase a remaining balance.'), { status: 409 });
        }
        const previousBalance = centsToDollars(previousCents);
        const auditId = randomUUID();
        transaction.update(cardRef, {
          currentBalance: nextBalance,
          currentBalanceCents: nextCents,
          updatedAt: FieldValue.serverTimestamp(),
        });
        transaction.create(options.db.doc(`giftCardAudit/${auditId}`), {
          auditId,
          salonId: owner.salonId,
          actorUid: uid,
          action: 'balance_adjustment',
          cardId,
          previousBalance,
          previousBalanceCents: previousCents,
          nextBalance,
          nextBalanceCents: nextCents,
          reason,
          createdAt: FieldValue.serverTimestamp(),
        });
        return { auditId, cardId, previousBalance, currentBalance: nextBalance };
      });
      return res.json({ ok: true, ...result });
    } catch (error: any) {
      return res.status(error.status || 500).json({ error: error.message || 'Gift card adjustment failed.' });
    }
  };

  return { availability, checkout, webhook, emulatorPay, promotional, redeem, adjust };
}
