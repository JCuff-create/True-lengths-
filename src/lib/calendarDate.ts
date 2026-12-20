const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

export type DateOnlyParts = {
  month: string;
  dayNum: number;
  weekday: string;
};

export type UpcomingLocalDate = {
  dayName: string;
  dayNum: string;
  dateStr: string;
};

function pad(value: number) {
  return String(value).padStart(2, '0');
}

export function isDateOnly(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = DATE_ONLY.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(year, month - 1, day, 12, 0, 0, 0);
  return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day;
}

export function parseDateOnlyLocal(value: unknown): Date | null {
  if (!isDateOnly(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

export function formatDateOnlyLocal(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function localTodayDateOnly(now = new Date()): string {
  return formatDateOnlyLocal(now);
}

export function addLocalDays(dateOnly: string, days: number): string {
  const parsed = parseDateOnlyLocal(dateOnly);
  if (!parsed) throw new Error('A valid calendar date is required.');
  parsed.setDate(parsed.getDate() + days);
  return formatDateOnlyLocal(parsed);
}

export function formatDateOnlyParts(value: unknown): DateOnlyParts | null {
  const parsed = parseDateOnlyLocal(value);
  if (!parsed) return null;
  return {
    month: parsed.toLocaleDateString('en-US', { month: 'short' }).toUpperCase(),
    dayNum: parsed.getDate(),
    weekday: parsed.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase(),
  };
}

export function buildUpcomingLocalDates(count = 6, now = new Date()): UpcomingLocalDate[] {
  const start = localTodayDateOnly(now);
  const out: UpcomingLocalDate[] = [];
  for (let offset = 1; out.length < count; offset += 1) {
    const dateStr = addLocalDays(start, offset);
    const parsed = parseDateOnlyLocal(dateStr);
    if (!parsed) continue;
    out.push({
      dayName: parsed.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase(),
      dayNum: pad(parsed.getDate()),
      dateStr,
    });
  }
  return out;
}

export function compareDateOnly(left: string, right: string): number {
  return left.localeCompare(right);
}
