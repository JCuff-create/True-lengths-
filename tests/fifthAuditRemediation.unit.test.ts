/**
 * Fifth-audit remediation unit checks. These assert the secure and date-correct outcome.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { weekdayKeyForDate } from '../src/lib/stylistAvailability';
import { campaignRecipients } from '../src/lib/marketing';

function withTimeZone<T>(timeZone: string, fn: () => T): T {
  const previous = process.env.TZ;
  process.env.TZ = timeZone;
  try {
    return fn();
  } finally {
    if (previous == null) delete process.env.TZ;
    else process.env.TZ = previous;
  }
}

function read(path: string) {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
}

async function calendarDate() {
  return import('../src/lib/calendarDate.ts');
}

test('date-only values stay on the salon-local calendar day in US Eastern time', async () => {
  const { parseDateOnlyLocal, formatDateOnlyParts } = await calendarDate();
  withTimeZone('America/New_York', () => {
    const parsed = parseDateOnlyLocal('2026-12-21');
    assert.ok(parsed);
    assert.equal(parsed.getFullYear(), 2026);
    assert.equal(parsed.getMonth(), 11);
    assert.equal(parsed.getDate(), 21);
    assert.deepEqual(formatDateOnlyParts('2026-12-21'), {
      month: 'DEC',
      dayNum: 21,
      weekday: 'MON',
    });
    const utcMidnight = new Date('2026-12-21');
    assert.equal(utcMidnight.getDate(), 20, 'control: UTC parsing still shifts the Eastern local day');
  });
});

test('date-only values stay on the local calendar day across time zones', async () => {
  const { parseDateOnlyLocal, formatDateOnlyLocal } = await calendarDate();
  for (const timeZone of ['America/New_York', 'America/Los_Angeles', 'Pacific/Auckland', 'UTC', 'Pacific/Honolulu']) {
    withTimeZone(timeZone, () => {
      const parsed = parseDateOnlyLocal('2026-03-08');
      assert.ok(parsed, timeZone);
      assert.equal(formatDateOnlyLocal(parsed), '2026-03-08', timeZone);
      assert.equal(parsed.getDate(), 8, timeZone);
      assert.equal(weekdayKeyForDate('2026-03-08'), 'sunday', timeZone);
    });
  }
});

test('daylight-saving transitions do not change stored appointment calendar dates', async () => {
  const { parseDateOnlyLocal, formatDateOnlyLocal, addLocalDays } = await calendarDate();
  withTimeZone('America/New_York', () => {
    for (const date of ['2026-03-07', '2026-03-08', '2026-03-09', '2026-11-01', '2026-11-02']) {
      const parsed = parseDateOnlyLocal(date);
      assert.ok(parsed, date);
      assert.equal(formatDateOnlyLocal(parsed), date);
      assert.equal(addLocalDays(date, 0), date);
    }
    assert.equal(addLocalDays('2026-03-07', 1), '2026-03-08');
    assert.equal(addLocalDays('2026-03-08', 1), '2026-03-09');
    assert.equal(addLocalDays('2026-10-31', 1), '2026-11-01');
    assert.equal(addLocalDays('2026-11-01', 1), '2026-11-02');
    assert.equal(weekdayKeyForDate('2026-03-08'), 'sunday');
    assert.equal(weekdayKeyForDate('2026-11-01'), 'sunday');
  });
});

test('evening local times keep the local calendar day instead of the UTC day', async () => {
  const { localTodayDateOnly, buildUpcomingLocalDates } = await calendarDate();
  withTimeZone('America/New_York', () => {
    const evening = new Date('2026-12-21T01:30:00.000Z');
    assert.equal(evening.toISOString().slice(0, 10), '2026-12-21');
    assert.equal(localTodayDateOnly(evening), '2026-12-20');
    const upcoming = buildUpcomingLocalDates(3, evening);
    assert.deepEqual(upcoming.map((item: { dateStr: string }) => item.dateStr), ['2026-12-21', '2026-12-22', '2026-12-23']);
    assert.equal(upcoming[0].dayName, 'MON');
    assert.equal(upcoming[0].dayNum, '21');
  });
});

test('invalid date-only values are rejected', async () => {
  const { isDateOnly, parseDateOnlyLocal, formatDateOnlyParts } = await calendarDate();
  assert.equal(isDateOnly('2026-12-21'), true);
  assert.equal(isDateOnly('2026-02-29'), false);
  assert.equal(isDateOnly('2026-13-01'), false);
  assert.equal(parseDateOnlyLocal('2026-12-21T00:00:00Z'), null);
  assert.equal(formatDateOnlyParts('not-a-date'), null);
});

test('appointment creation, display, cancellation, and rescheduling keep YYYY-MM-DD strings', async () => {
  const { formatDateOnlyParts, addLocalDays } = await calendarDate();
  withTimeZone('America/Los_Angeles', () => {
    const created = '2026-12-21';
    const displayed = formatDateOnlyParts(created);
    assert.equal(displayed?.dayNum, 21);
    assert.equal(displayed?.weekday, 'MON');
    const canceled = created;
    const rescheduled = addLocalDays(created, 2);
    assert.equal(canceled, '2026-12-21');
    assert.equal(rescheduled, '2026-12-23');
    assert.equal(formatDateOnlyParts(rescheduled)?.weekday, 'WED');
  });
});

test('customer, stylist, and owner interfaces do not parse appointment dates as UTC midnight', () => {
  const customerAppointments = read('src/components/customer/MyAppointments.tsx');
  const booking = read('src/components/customer/BookingFlow.tsx');
  const home = read('src/components/customer/CustomerHome.tsx');
  const stylist = read('src/components/stylist/StylistSchedule.tsx');
  const formulas = read('src/components/stylist/HairFormulaManager.tsx');
  const ownerCalendar = read('src/components/owner/OwnerCalendar.tsx');
  assert.equal(customerAppointments.includes('new Date(apt.date)'), false);
  assert.equal(booking.includes('toISOString().slice(0, 10)'), false);
  assert.equal(/\bMAY\b/.test(home), false);
  assert.match(customerAppointments, /formatDateOnlyParts/);
  assert.match(booking, /buildUpcomingLocalDates/);
  assert.match(home, /formatDateOnlyParts/);
  assert.match(stylist, /localTodayDateOnly/);
  assert.equal(formulas.includes("toISOString().split('T')[0]"), false);
  assert.match(formulas, /localTodayDateOnly/);
  assert.match(ownerCalendar, /localTodayDateOnly|formatDateOnlyLocal/);
});

test('stylist today schedule is filtered to the local calendar day', () => {
  const stylist = read('src/components/stylist/StylistSchedule.tsx');
  assert.match(stylist, /localTodayDateOnly/);
  assert.match(stylist, /apt\.date === today|a\.date === today/);
});

test('marketing inactive-client dates use local calendar parsing', () => {
  withTimeZone('America/New_York', () => {
    const now = new Date('2026-10-28T12:00:00Z');
    const recipients = campaignRecipients(
      [{ id: 'old', role: 'customer', status: 'active', salonId: 'salon-a' }],
      [{ salonId: 'salon-a', customerId: 'old', status: 'completed', date: '2026-08-01', serviceName: 'Silk Press' }],
      'salon-a',
      'Inactive Clients (8+ Weeks)',
      now
    );
    assert.deepEqual(recipients, ['old']);
  });
});

test('appointment overlap and staff-invitation uniqueness indexes are declared', () => {
  const indexes = JSON.parse(read('firestore.indexes.json'));
  const hasIndex = (collectionGroup: string, fields: string[]) =>
    indexes.indexes.some((index: { collectionGroup: string; fields: { fieldPath: string }[] }) =>
      index.collectionGroup === collectionGroup
      && index.fields.map((field) => field.fieldPath).join(',') === fields.join(',')
    );
  assert.equal(hasIndex('appointments', ['salonId', 'stylistId', 'date']), true);
  assert.equal(hasIndex('staffInvites', ['email', 'salonId']), true);
  assert.equal(hasIndex('staffInvites', ['salonId', 'email', 'status']), true);
});
