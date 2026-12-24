import assert from 'node:assert/strict';
import test from 'node:test';
import { publishableAvatar, publicStylistResponse } from '../src/lib/publicStylist';
import { createPublicStylistHandler } from '../src/server/publicStylists';

const TOKENIZED = 'https://firebasestorage.googleapis.com/v0/b/bucket/o/users%2Fstylist-private%2Favatar?alt=media&token=fixture-private-token';
const PUBLIC_OBJECT = 'https://firebasestorage.googleapis.com/v0/b/bucket/o/public%2Fstylists%2Fstylist-public%2Favatar?alt=media';
const UNSPLASH = 'https://images.unsplash.com/photo-public-stylist';

type Card = { id: string; data: Record<string, unknown> };

function memoryDb(collections: Record<string, Card[]>) {
  const queried: string[] = [];
  return {
    queried,
    collection(name: string) {
      queried.push(name);
      return {
        where(field: string, op: string, value: string) {
          const matched = (collections[name] || []).filter((card) => op === '==' && card.data[field] === value);
          return {
            limit(max: number) {
              return {
                get: async () => {
                  const docs = matched.slice(0, max);
                  return {
                    size: docs.length,
                    docs: docs.map((card) => ({ id: card.id, data: () => card.data })),
                  };
                },
              };
            },
          };
        },
      };
    },
  };
}

function invoke(handler: ReturnType<typeof createPublicStylistHandler>, salonId: string) {
  return new Promise<{ statusCode: number; body: any }>((resolve, reject) => {
    const response = {
      statusCode: 200,
      body: undefined as unknown,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      json(payload: unknown) {
        this.body = payload;
        resolve(this);
        return this;
      },
    };
    Promise.resolve(handler({ query: { salonId } } as any, response as any, () => undefined)).catch(reject);
  });
}

test('publishable avatars keep only approved public images', () => {
  assert.equal(publishableAvatar(''), '');
  assert.equal(publishableAvatar('   '), '');
  assert.equal(publishableAvatar('/api/avatars/stylist-1'), '');
  assert.equal(publishableAvatar('/api/avatars/stylist-1?v=1710000000000'), '');
  assert.equal(publishableAvatar(TOKENIZED), '');
  assert.equal(publishableAvatar('https://firebasestorage.googleapis.com/v0/b/bucket/o/users/stylist-1/avatar?alt=media'), '');
  assert.equal(publishableAvatar(`${PUBLIC_OBJECT}&token=fixture-private-token`), '');
  assert.equal(publishableAvatar('https://example.com/a.jpg'), '');
  assert.equal(publishableAvatar(UNSPLASH), UNSPLASH);
  assert.equal(publishableAvatar(PUBLIC_OBJECT), PUBLIC_OBJECT);
});

test('public stylist responses drop confidential fields and private avatar references', () => {
  const published = publicStylistResponse({
    name: 'Public Stylist',
    avatar: TOKENIZED,
    commissionRate: 0.62,
    email: 'stylist@example.com',
    phone: '555-0100',
    notes: 'private note',
    salonId: 'salon-a',
    active: true,
  }, 'stylist-private');
  assert.equal(published.avatar, '');
  assert.equal(published.commissionRate, undefined);
  assert.equal(published.email, undefined);
  assert.equal(published.phone, undefined);
  assert.equal(published.notes, undefined);
  const serialized = JSON.stringify(published);
  assert.equal(serialized.includes('token='), false);
  assert.equal(serialized.includes('users%2F'), false);
  assert.equal(serialized.includes('commissionRate'), false);
  assert.equal(serialized.includes('555-0100'), false);
});

test('the public directory reads only approved public cards', async () => {
  const db = memoryDb({
    stylists: [
      {
        id: 'stylist-private',
        data: {
          name: 'Private Only',
          salonId: 'salon-a',
          active: true,
          avatar: TOKENIZED,
          commissionRate: 0.62,
          email: 'private@example.com',
        },
      },
    ],
    publicStylists: [
      {
        id: 'stylist-private',
        data: {
          name: 'Approved Stylist',
          salonId: 'salon-a',
          active: true,
          avatar: TOKENIZED,
          commissionRate: 0.91,
          email: 'leak@example.com',
          phone: '555-0199',
          notes: 'internal',
        },
      },
      {
        id: 'stylist-api',
        data: { name: 'API Reference', salonId: 'salon-a', active: true, avatar: '/api/avatars/stylist-api' },
      },
      {
        id: 'stylist-public',
        data: { name: 'Public Photo', salonId: 'salon-a', active: true, avatar: PUBLIC_OBJECT },
      },
      {
        id: 'stylist-photo',
        data: { name: 'Unsplash Photo', salonId: 'salon-a', active: true, avatar: UNSPLASH },
      },
      {
        id: 'stylist-inactive',
        data: { name: 'Inactive Stylist', salonId: 'salon-a', active: false, avatar: UNSPLASH },
      },
      {
        id: 'other-salon',
        data: { name: 'Other Salon', salonId: 'salon-b', active: true, avatar: TOKENIZED },
      },
    ],
  });
  const response = await invoke(createPublicStylistHandler(db as any), 'salon-a');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(db.queried, ['publicStylists']);
  assert.equal(db.queried.includes('stylists'), false);
  const names = response.body.stylists.map((stylist: { name: string }) => stylist.name);
  assert.deepEqual(names, ['Approved Stylist', 'API Reference', 'Public Photo', 'Unsplash Photo']);
  const serialized = JSON.stringify(response.body);
  assert.equal(serialized.includes('token='), false);
  assert.equal(serialized.includes('users%2F'), false);
  assert.equal(serialized.includes('/api/avatars/'), false);
  assert.equal(serialized.includes('commissionRate'), false);
  assert.equal(serialized.includes('leak@example.com'), false);
  assert.equal(serialized.includes('555-0199'), false);
  assert.equal(serialized.includes('Private Only'), false);
  assert.equal(serialized.includes('Inactive Stylist'), false);
  assert.equal(serialized.includes('Other Salon'), false);
  assert.equal(response.body.stylists[0].avatar, '');
  assert.equal(response.body.stylists[1].avatar, '');
  assert.equal(response.body.stylists[2].avatar, PUBLIC_OBJECT);
  assert.equal(response.body.stylists[3].avatar, UNSPLASH);
});

test('the public directory rejects an invalid salon and an oversized directory', async () => {
  const invalid = await invoke(createPublicStylistHandler(memoryDb({}) as any), '../salon');
  assert.equal(invalid.statusCode, 400);
  const cards = Array.from({ length: 201 }, (_, index) => ({
    id: `stylist-${index}`,
    data: { name: `Stylist ${index}`, salonId: 'salon-a', active: true, avatar: '' },
  }));
  const oversized = await invoke(createPublicStylistHandler(memoryDb({ publicStylists: cards }) as any), 'salon-a');
  assert.equal(oversized.statusCode, 503);
});
