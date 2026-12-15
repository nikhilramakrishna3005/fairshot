import { localTime, longDate } from '../../lib/dates.ts';

// India has a single zone without daylight saving, and Intl's short name for it is "GMT+5:30",
// so the familiar abbreviation is spelled out here.
const ZONE_ABBREVIATIONS: Record<string, string> = {
  'Asia/Kolkata': 'IST',
  'Asia/Calcutta': 'IST',
};

export interface WallClock {
  /** "yyyy-MM-dd" */
  date: string;
  /** "HH:mm:ss" */
  time: string;
}

/**
 * The wall clock of an ISO-8601 local timestamp the API already resolved in the consulate's
 * zone ("2026-12-16T09:00:00+05:30"). Reading it from the string keeps the browser's own zone
 * out of the calculation.
 */
export function wallClock(localIso: string): WallClock | null {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?/.exec(localIso);
  if (!match) return null;
  return { date: match[1]!, time: `${match[2]}${match[3] ?? ':00'}` };
}

export function zoneLabel(timeZone: string): string {
  const known = ZONE_ABBREVIATIONS[timeZone];
  if (known) return known;
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' })
      .formatToParts(new Date(0))
      .find((entry) => entry.type === 'timeZoneName');
    return part?.value ?? timeZone;
  } catch {
    return timeZone;
  }
}

/** "9:00 AM IST" */
export function slotTime(localIso: string, timeZone: string): string {
  const clock = wallClock(localIso);
  return clock ? `${localTime(clock.time)} ${zoneLabel(timeZone)}` : localIso;
}

/** "9:00 AM – 9:45 AM IST" */
export function slotTimeRange(localStartsAt: string, localEndsAt: string, timeZone: string): string {
  const start = wallClock(localStartsAt);
  const end = wallClock(localEndsAt);
  if (!start || !end) return slotTime(localStartsAt, timeZone);
  return `${localTime(start.time)} – ${localTime(end.time)} ${zoneLabel(timeZone)}`;
}

/** "Wednesday, December 16" */
export function slotDate(localIso: string): string {
  const clock = wallClock(localIso);
  return clock ? longDate(clock.date) : localIso;
}

/** An instant (e.g. when registration opens) as "12:12 AM IST" in the consulate's zone. */
export function instantClock(iso: string, timeZone: string): string {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return iso;
  const time = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(instant);
  return `${time} ${zoneLabel(timeZone)}`;
}
