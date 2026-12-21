import React, { useState } from 'react';
import { Gift } from 'lucide-react';
import { auth } from '../../lib/firebase';
import { redeemGiftCard } from '../../lib/giftCardClient';

export const GiftCardRedemption: React.FC = () => {
  const [cardId, setCardId] = useState('');
  const [amount, setAmount] = useState('25');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!auth.currentUser) {
      setMessage('Sign in to redeem a gift card.');
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const receipt = await redeemGiftCard({
        cardId: cardId.trim(),
        amount: Number(amount),
        token: await auth.currentUser.getIdToken(),
      });
      setMessage(`Redeemed $${Number(amount).toFixed(2)}. Remaining balance $${receipt.currentBalance.toFixed(2)}.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Gift card redemption failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="bg-white border border-[#B68A4C]/30 rounded-2xl p-4 space-y-3 shadow-xs">
      <div className="flex items-center gap-2">
        <Gift className="w-4 h-4 text-[#8B5E34]" />
        <h3 className="font-serif font-bold text-[#2D2D2D]">Redeem gift card</h3>
      </div>
      <input
        value={cardId}
        onChange={(event) => setCardId(event.target.value)}
        placeholder="Gift card ID"
        className="w-full px-3 py-2 bg-white border border-[#B68A4C]/30 rounded-xl text-xs"
        required
      />
      <input
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
        placeholder="Amount"
        type="number"
        min="0.01"
        step="0.01"
        className="w-full px-3 py-2 bg-white border border-[#B68A4C]/30 rounded-xl text-xs"
        required
      />
      <button disabled={busy} className="px-4 py-2 rounded-xl bg-[#8B5E34] text-white text-xs font-bold">
        {busy ? 'Redeeming…' : 'Redeem'}
      </button>
      {message && <p className="text-[11px] text-[#2D2D2D]">{message}</p>}
    </form>
  );
};
