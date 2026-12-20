import type { BookingSummary, Hold } from '../../api/types.ts';

/**
 * What became of the hold that used an applicant's admission or offer. The queue entry stays
 * CONSUMED whatever happens to the hold (a release is not a second turn), so the entry alone
 * cannot tell an active checkout from a released, expired or paid one.
 */
export type ConsumedOutcome =
  | { kind: 'checking' }
  | { kind: 'active'; holdId: string; expiresAt: string }
  | { kind: 'confirmed'; bookingId: string | null }
  | { kind: 'released' }
  | { kind: 'expired' }
  /** The hold is not known to this tab (for example after a reload) and no booking was found. */
  | { kind: 'unknown' };

export interface ConsumedFacts {
  /** False while the lookups are in flight. */
  loaded: boolean;
  /** The customer's booking for this slot, if their history has one. */
  booking: Pick<BookingSummary, 'bookingId'> | null;
  /** The server's view of the last hold this tab created for the slot. */
  hold: Pick<Hold, 'holdId' | 'status' | 'expiresAt'> | null;
}

/** {@code now} must already be corrected for server clock skew. */
export function resolveConsumed({ loaded, booking, hold }: ConsumedFacts, now: Date): ConsumedOutcome {
  if (!loaded) return { kind: 'checking' };
  if (booking) return { kind: 'confirmed', bookingId: booking.bookingId };
  if (!hold) return { kind: 'unknown' };
  switch (hold.status) {
    case 'CONVERTED':
      return { kind: 'confirmed', bookingId: null };
    case 'RELEASED':
      return { kind: 'released' };
    case 'EXPIRED':
      return { kind: 'expired' };
    case 'ACTIVE': {
      // The server marks a hold EXPIRED lazily; past its deadline it can no longer be paid.
      const expiry = Date.parse(hold.expiresAt);
      return !Number.isNaN(expiry) && expiry > now.getTime()
        ? { kind: 'active', holdId: hold.holdId, expiresAt: hold.expiresAt }
        : { kind: 'expired' };
    }
  }
}

/** The booking for one slot in a newest-first history page. */
export function bookingForSlot<T extends Pick<BookingSummary, 'showtimeId'>>(items: T[], slotId: number): T | null {
  return items.find((item) => item.showtimeId === slotId) ?? null;
}
