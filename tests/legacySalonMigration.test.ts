import assert from 'node:assert/strict';
import test from 'node:test';
import { planLegacySalonMigration } from '../src/lib/legacySalonMigration';

test('legacy users without salonId stay ambiguous and are never assigned a default salon', () => {
  const plan = planLegacySalonMigration([
    { collection: 'users', id: 'legacy-user', data: { role: 'customer', name: 'Legacy' } },
    { collection: 'appointments', id: 'orphan-apt', data: { customerId: 'legacy-user' } },
  ]);
  assert.equal(plan[0].action, 'ambiguous');
  assert.equal(plan[1].action, 'ambiguous');
  assert.equal(plan.some((item) => 'salonId' in item && item.salonId === 'truelengths-main'), false);
});

test('related records propose a salon only when every explicit owner agrees', () => {
  const plan = planLegacySalonMigration([
    { collection: 'users', id: 'cust-a', data: { salonId: 'salon-a', role: 'customer' } },
    { collection: 'users', id: 'sty-a', data: { salonId: 'salon-a', role: 'stylist' } },
    { collection: 'appointments', id: 'apt-a', data: { customerId: 'cust-a', stylistId: 'sty-a' } },
    { collection: 'users', id: 'cust-b', data: { salonId: 'salon-b', role: 'customer' } },
    { collection: 'appointments', id: 'apt-conflict', data: { customerId: 'cust-a', stylistId: 'sty-b' } },
    { collection: 'users', id: 'sty-b', data: { salonId: 'salon-b', role: 'stylist' } },
  ]);
  const appointment = plan.find((item) => item.id === 'apt-a');
  const conflict = plan.find((item) => item.id === 'apt-conflict');
  assert.equal(appointment?.action, 'propose');
  assert.equal(appointment && 'salonId' in appointment ? appointment.salonId : null, 'salon-a');
  assert.equal(conflict?.action, 'ambiguous');
});

test('documents that already have salonId are kept', () => {
  const plan = planLegacySalonMigration([
    { collection: 'services', id: 'svc-a', data: { salonId: 'salon-a', name: 'Silk Press' } },
  ]);
  assert.deepEqual(plan[0], { collection: 'services', id: 'svc-a', action: 'keep', salonId: 'salon-a' });
});
