import type { SeatMapEntry, SeatStatus, ShowtimeDetail, VisaSlot, VisaUnit } from '../../api/types.ts';
import { unitNumber } from './availability.ts';
import { wallClock } from './time.ts';

/** Category codes are URL-safe ("B1-B2"); applicants know the visitor visa as "B1/B2". */
export function displayCode(code: string): string {
  return code === 'B1-B2' ? 'B1/B2' : code;
}

export function unitStatusLabel(status: SeatStatus): string {
  switch (status) {
    case 'AVAILABLE':
      return 'Open';
    case 'HELD':
      return 'Being reserved';
    case 'BOOKED':
      return 'Reserved';
    case 'RELEASED':
    case 'OFFERED':
      return 'Held for the line';
  }
}

/**
 * The checkout session stores held units in the shared inventory shape. Unit labels come from
 * the backend as row letter + number ("A2"), which maps back without another request.
 */
export function unitAsSeat(unit: VisaUnit): SeatMapEntry {
  return {
    seatId: unit.seatId,
    rowLabel: unit.label.replace(/\d+$/, ''),
    seatNumber: unitNumber(unit.label) ?? 0,
    category: 'STANDARD',
    price: unit.fee,
    status: unit.status,
  };
}

/** What an appointment summary shows, from whichever persisted resource the page has loaded. */
export interface AppointmentFacts {
  category: string;
  consulate: string;
  address: string | null;
  /** "yyyy-MM-dd" in {@code timeZone} */
  date: string;
  /** "HH:mm:ss" in {@code timeZone} */
  startTime: string;
  endTime: string | null;
  timeZone: string;
}

export function factsFromShowtime(showtime: ShowtimeDetail): AppointmentFacts {
  return {
    category: showtime.movie.title,
    consulate: showtime.theater.name,
    address: showtime.theater.address,
    date: showtime.localDate,
    startTime: showtime.localStartTime,
    endTime: showtime.localEndTime,
    timeZone: showtime.timeZone,
  };
}

export function factsFromSlot(slot: VisaSlot, address: string | null): AppointmentFacts | null {
  const start = wallClock(slot.localStartsAt);
  const end = wallClock(slot.localEndsAt);
  if (!start) return null;
  return {
    category: slot.category.name,
    consulate: slot.consulate.name,
    address,
    date: start.date,
    startTime: start.time,
    endTime: end?.time ?? null,
    timeZone: slot.timeZone,
  };
}
