import { auth } from './firebase';
import { validPoints, type LoyaltyTier } from './loyaltyPolicy';
export type RedemptionReceipt = { transactionId: string; rewardId: string; rewardTitle: string; pointsSpent: number; balance: number; tier: LoyaltyTier; replayed: boolean };
export class LoyaltyRequestError extends Error {
  constructor(public code: string, message: string) { super(message); }
}
async function post(path: string, body: unknown, token: string, fetcher: typeof fetch) {
  if (!token) throw new LoyaltyRequestError('AUTH_REQUIRED', 'Sign in to continue.');
  let response: Response;
  try { response = await fetcher(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }); }
  catch { throw new LoyaltyRequestError('LOYALTY_UNCONFIRMED', 'The operation was not confirmed. Retry without changing the request to avoid duplicates.'); }
  let data;
  try { data = await response.json(); } catch { throw new LoyaltyRequestError('LOYALTY_UNCONFIRMED', 'The operation was not confirmed. Please retry.'); }
  if (!response.ok) throw new LoyaltyRequestError(typeof data?.error?.code === 'string' ? data.error.code : 'LOYALTY_UNAVAILABLE',
    typeof data?.error?.message === 'string' ? data.error.message : 'The loyalty operation could not be confirmed.');
  return data;
}
export async function requestRedemption(rewardId: string, requestId: string, token: string, fetcher: typeof fetch = fetch): Promise<RedemptionReceipt> {
  const result = await post('/api/loyalty/redeem', { rewardId, requestId }, token, fetcher);
  if (!result || typeof result.transactionId !== 'string' || result.rewardId !== rewardId || typeof result.rewardTitle !== 'string' ||
    !validPoints(result.pointsSpent) || result.pointsSpent < 1 || !validPoints(result.balance) || !['Gold', 'Platinum', 'Diamond'].includes(result.tier)) {
    throw new LoyaltyRequestError('LOYALTY_UNCONFIRMED', 'The redemption was not confirmed. Retry the same reward.');
  }
  return result;
}
const pendingRedemptions = new Map<string, string>();
export async function redeemLoyaltyReward(rewardId: string): Promise<RedemptionReceipt> {
  const user = auth.currentUser;
  if (!user) throw new LoyaltyRequestError('AUTH_REQUIRED', 'Sign in to redeem a reward.');
  const key = `truelengths:loyalty-pending:${user.uid}:${rewardId}`;
  let requestId = pendingRedemptions.get(key);
  try { requestId ||= window.localStorage.getItem(key) || undefined; } catch { /* In-memory retry protection remains available. */ }
  if (!requestId || !/^[a-f0-9-]{36}$/i.test(requestId)) requestId = crypto.randomUUID();
  pendingRedemptions.set(key, requestId);
  try { window.localStorage.setItem(key, requestId); } catch { /* Storage may be unavailable. */ }
  const receipt = await requestRedemption(rewardId, requestId, await user.getIdToken());
  pendingRedemptions.delete(key);
  try { window.localStorage.removeItem(key); } catch { /* Safe to replay a confirmed receipt if storage is read-only. */ }
  return receipt;
}
export async function requestAppointmentStatus(appointmentId: string, status: 'upcoming' | 'in_progress' | 'completed', token: string, fetcher: typeof fetch = fetch) {
  const result = await post(`/api/loyalty/appointments/${encodeURIComponent(appointmentId)}/status`, { status }, token, fetcher);
  if (!result || result.status !== status || !validPoints(result.pointsAwarded)) throw new LoyaltyRequestError('LOYALTY_UNCONFIRMED', 'The service update was not confirmed. Please retry.');
  return result as { status: typeof status; pointsAwarded: number; transactionId?: string; replayed: boolean };
}
