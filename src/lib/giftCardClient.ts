export type GiftCardRedemptionReceipt = {
  redemptionId: string;
  cardId: string;
  previousBalance: number;
  currentBalance: number;
  replayed: boolean;
};

type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

const memory = new Map<string, string>();

function defaultStorage(): StorageLike {
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
  return {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => { memory.set(key, value); },
    removeItem: (key) => { memory.delete(key); },
  };
}

export async function redeemGiftCard(input: {
  cardId: string;
  amount: number;
  token: string;
  fetcher?: typeof fetch;
  storage?: StorageLike;
}): Promise<GiftCardRedemptionReceipt> {
  const fetcher = input.fetcher || fetch;
  const storage = input.storage || defaultStorage();
  const pendingKey = `truelengths:gift-redeem:${input.cardId}:${input.amount}`;
  let idempotencyKey = storage.getItem(pendingKey) || '';
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) {
    idempotencyKey = crypto.randomUUID();
    storage.setItem(pendingKey, idempotencyKey);
  }
  let response: Response;
  try {
    response = await fetcher('/api/gift-cards/redeem', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${input.token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({ cardId: input.cardId, amount: input.amount, idempotencyKey }),
    });
  } catch {
    throw new Error('The gift card redemption was not confirmed. Retry without changing the amount.');
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof payload.error === 'string' ? payload.error : 'Gift card redemption failed.');
  storage.removeItem(pendingKey);
  return payload as GiftCardRedemptionReceipt;
}
