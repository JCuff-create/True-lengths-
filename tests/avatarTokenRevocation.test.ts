import assert from 'node:assert/strict';
import test from 'node:test';
import { planAvatarTokenRevocation, PRIVATE_AVATAR_OBJECTS } from '../src/server/avatarTokenRevocation';

test('avatar token revocation plans only the three private objects and does not echo tokens', () => {
  const plan = planAvatarTokenRevocation(PRIVATE_AVATAR_OBJECTS.map((name) => ({ name, hasDownloadToken: true })));
  assert.deepEqual(plan.map((item) => item.action), ['revoke', 'revoke', 'revoke']);
  assert.equal(JSON.stringify(plan).includes('token='), false);
  assert.equal(JSON.stringify(plan).includes('firebaseStorageDownloadTokens'), false);
});

test('avatar token revocation keeps objects that already have no download token', () => {
  const [first, ...rest] = PRIVATE_AVATAR_OBJECTS;
  const plan = planAvatarTokenRevocation([
    { name: first, hasDownloadToken: false },
    ...rest.map((name) => ({ name, hasDownloadToken: true })),
  ]);
  assert.equal(plan[0].action, 'keep');
  assert.equal(plan.slice(1).every((item) => item.action === 'revoke'), true);
});

test('avatar token revocation reports a missing private object instead of inventing a write', () => {
  const plan = planAvatarTokenRevocation([]);
  assert.equal(plan.every((item) => item.action === 'missing'), true);
  assert.equal(plan.length, PRIVATE_AVATAR_OBJECTS.length);
});
