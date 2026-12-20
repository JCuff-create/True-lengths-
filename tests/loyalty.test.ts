import assert from 'node:assert/strict';
import test from 'node:test';
import { personalProfilePatch } from '../src/lib/personalProfile';
import { loyaltyProgress, tierForLifetime, validPoints } from '../src/lib/loyaltyPolicy';
import { requestRedemption, requestAppointmentStatus } from '../src/lib/loyaltyClient';

test('personal profile updates include only approved fields, never balances or identity/access fields', () => {
  const patch = personalProfilePatch({ name: ' Updated ', phone: ' 555-0100 ', avatar: 'https://images.unsplash.com/photo-1', hairType: '4C', notes: 'Care preferences',
    role: 'owner', status: 'active', salonId: 'another', loyaltyPoints: 9999, loyaltyTier: 'Diamond', loyaltyLifetimePoints: 9999, email: 'spoof@example.com', uid: 'other', id: 'other', memberSince: '2000' });
  assert.deepEqual(patch, { name: 'Updated', phone: '555-0100', avatar: 'https://images.unsplash.com/photo-1', hairType: '4C', notes: 'Care preferences' });
  for (const input of [{ name: '' }, { name: 'x'.repeat(121) }, { phone: 'x'.repeat(41) }, { avatar: 'javascript:alert(1)' }, { notes: 'x'.repeat(2001) }]) {
    assert.throws(() => personalProfilePatch(input));
  }
});
test('loyalty thresholds are based on earned points and balances require safe nonnegative integers', () => {
  assert.equal(tierForLifetime(499), 'Gold'); assert.equal(tierForLifetime(500), 'Platinum'); assert.equal(tierForLifetime(1000), 'Diamond');
  assert.deepEqual(loyaltyProgress(450), { nextTier: 'Platinum', remaining: 50 });
  assert.equal(loyaltyProgress(1000).nextTier, null);
  for (const invalid of [-1, 1.5, '100', NaN, Infinity, 1000000001]) assert.equal(validPoints(invalid), false);
});
test('redemption client sends identity token, reward ID and retry ID, never a price or target customer', async () => {
  const receipt = { transactionId: 'fixture-receipt', rewardId: 'reward-1', rewardTitle: 'Care reward', pointsSpent: 100, balance: 50, tier: 'Gold', replayed: false };
  const result = await requestRedemption('reward-1', 'fixture-request', 'fixture-token', async (url, init) => {
    assert.equal(url, '/api/loyalty/redeem');
    assert.equal((init?.headers as Record<string, string>).Authorization, 'Bearer fixture-token');
    assert.deepEqual(JSON.parse(String(init?.body)), { rewardId: 'reward-1', requestId: 'fixture-request' });
    return Response.json(receipt);
  });
  assert.deepEqual(result, receipt);
});
test('loyalty clients reject unsigned requests, failures and incomplete success responses', async () => {
  let calls = 0;
  await assert.rejects(requestRedemption('r1', 'request', '', async () => { calls++; return Response.json({}); })); assert.equal(calls, 0);
  for (const response of [Response.json({ error: { code: 'INSUFFICIENT_POINTS', message: 'Not enough points' } }, { status: 409 }),
    Response.json(null), Response.json({}), new Response('<html>App</html>')]) {
    await assert.rejects(requestRedemption('r1', 'request', 'token', async () => response));
  }
  await assert.rejects(requestRedemption('r1', 'request', 'token', async () => { throw new Error('Network failure'); }), /not confirmed/);
  await assert.rejects(requestAppointmentStatus('apt1', 'completed', 'token', async () => Response.json({ status: 'completed' })));
  const result = await requestAppointmentStatus('apt1', 'completed', 'token', async (url, init) => {
    assert.equal(url, '/api/loyalty/appointments/apt1/status'); assert.deepEqual(JSON.parse(String(init?.body)), { status: 'completed' });
    return Response.json({ status: 'completed', pointsAwarded: 75, replayed: false });
  });
  assert.equal(result.pointsAwarded, 75);
});
