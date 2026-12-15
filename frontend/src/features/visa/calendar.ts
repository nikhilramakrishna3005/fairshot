import { addDays } from '../../lib/dates.ts';

// Months are "yyyy-MM" and dates "yyyy-MM-dd" in the consulate's zone. Like lib/dates, all
// arithmetic runs in UTC so the browser's zone never shifts a day.

export const WEEKDAY_HEADERS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function shiftMonth(month: string, delta: number): string {
  const [year = 1970, monthIndex = 1] = month.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, monthIndex - 1 + delta, 1));
  return shifted.toISOString().slice(0, 7);
}

export function monthTitle(month: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(
    new Date(`${month}-01T00:00:00Z`),
  );
}

function daysInMonth(month: string): number {
  const [year = 1970, monthIndex = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthIndex, 0)).getUTCDate();
}

/** Monday-first weeks of a month; days outside the month are null. */
export function monthGrid(month: string): Array<Array<string | null>> {
  const first = `${month}-01`;
  // getUTCDay: Sunday 0 … Saturday 6; shift so Monday is column 0.
  const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  const cells: Array<string | null> = Array.from({ length: lead }, () => null);
  for (let day = 0; day < daysInMonth(month); day++) cells.push(addDays(first, day));
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks: Array<Array<string | null>> = [];
  for (let index = 0; index < cells.length; index += 7) weeks.push(cells.slice(index, index + 7));
  return weeks;
}

/** The month's dates on or after {@code fromDate}: the only days worth asking the API about. */
export function datesInMonthFrom(month: string, fromDate: string): string[] {
  return monthGrid(month)
    .flat()
    .filter((date): date is string => date !== null && date >= fromDate);
}

/** Calendar keyboard movement (WAI-ARIA date grid pattern). Returns null for unhandled keys. */
export function moveDate(date: string, key: string): string | null {
  const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  switch (key) {
    case 'ArrowLeft':
      return addDays(date, -1);
    case 'ArrowRight':
      return addDays(date, 1);
    case 'ArrowUp':
      return addDays(date, -7);
    case 'ArrowDown':
      return addDays(date, 7);
    case 'Home':
      return addDays(date, -weekday);
    case 'End':
      return addDays(date, 6 - weekday);
    case 'PageUp':
      return sameDayIn(shiftMonth(monthOf(date), -1), date);
    case 'PageDown':
      return sameDayIn(shiftMonth(monthOf(date), 1), date);
    default:
      return null;
  }
}

function sameDayIn(month: string, date: string): string {
  const day = Math.min(Number(date.slice(8, 10)), daysInMonth(month));
  return `${month}-${String(day).padStart(2, '0')}`;
}
