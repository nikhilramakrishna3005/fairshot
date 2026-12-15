import type { SeatMapEntry } from '../../api/types.ts';

/** Mirrors HoldService.MAX_SEATS_PER_HOLD; the server enforces it regardless. */
export const MAX_SEATS = 10;

/** Protected sales allow exactly one seat per hold (PROTECTED_SALE_ONE_SEAT). */
export const PROTECTED_MAX_SEATS = 1;

export function maxSeatsForSale(protectedSale: boolean): number {
  return protectedSale ? PROTECTED_MAX_SEATS : MAX_SEATS;
}

/** Only AVAILABLE seats are choosable; RELEASED and OFFERED are already non-AVAILABLE. */
export function isSeatSelectable(seat: SeatMapEntry): boolean {
  return seat.status === 'AVAILABLE';
}

/** Drops selected seats that a refreshed seat map no longer reports as AVAILABLE. */
export function reconcileSelection(
  selected: ReadonlySet<number>,
  seats: SeatMapEntry[],
): { kept: Set<number>; lost: SeatMapEntry[] } {
  const kept = new Set<number>();
  const lost: SeatMapEntry[] = [];
  const byId = new Map(seats.map((seat) => [seat.seatId, seat]));
  for (const seatId of selected) {
    const seat = byId.get(seatId);
    if (seat && isSeatSelectable(seat)) kept.add(seatId);
    else if (seat) lost.push(seat);
  }
  return { kept, lost };
}

export function selectedSeats(selected: ReadonlySet<number>, seats: SeatMapEntry[]): SeatMapEntry[] {
  return seats.filter((seat) => selected.has(seat.seatId));
}

/** Sums in cents so 3 × 12.50 + 16.00 is exact; the server computes the authoritative amount. */
export function total(seats: ReadonlyArray<{ price: number }>): number {
  return seats.reduce((sum, seat) => sum + Math.round(seat.price * 100), 0) / 100;
}

/**
 * Marks seats the server reported as unavailable (409 SEATS_UNAVAILABLE) until the next refresh.
 * Already non-AVAILABLE statuses (HELD, BOOKED, RELEASED, OFFERED) are left unchanged.
 */
export function markUnavailable(seats: SeatMapEntry[], seatIds: number[]): SeatMapEntry[] {
  const taken = new Set(seatIds);
  return seats.map((seat) =>
    taken.has(seat.seatId) && seat.status === 'AVAILABLE' ? { ...seat, status: 'HELD' } : seat,
  );
}

/** Whether another AVAILABLE seat may be added without exceeding the sale's seat cap. */
export function canSelectAnother(selectedCount: number, protectedSale: boolean): boolean {
  return selectedCount < maxSeatsForSale(protectedSale);
}
