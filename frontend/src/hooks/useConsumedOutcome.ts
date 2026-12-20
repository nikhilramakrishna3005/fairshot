import { useEffect, useState } from 'react';
import { ApiError, type ApiClient } from '../api/client.ts';
import type { CurrentUser } from '../api/types.ts';
import { bookingForSlot, resolveConsumed, type ConsumedFacts, type ConsumedOutcome } from '../features/visa/consumed.ts';

const NOT_LOADED: ConsumedFacts = { loaded: false, booking: null, hold: null };
/** The API's largest page. Newest first, so a booking for a slot whose admission was just used is on it. */
const HISTORY_PAGE_SIZE = 50;

export interface UseConsumedOutcomeOptions {
  api: ApiClient;
  slotId: number;
  user: CurrentUser | null;
  /** True while the applicant's queue entry is CONSUMED. */
  consumed: boolean;
  /** The last hold this tab created for the slot, if any. */
  holdId: string | null;
  /** Skew-corrected server time. */
  now: Date;
}

/**
 * Reads, without changing anything, what became of the hold that used the applicant's admission:
 * their booking history and the hold itself. Neither read extends a hold.
 */
export function useConsumedOutcome({ api, slotId, user, consumed, holdId, now }: UseConsumedOutcomeOptions): ConsumedOutcome {
  const [facts, setFacts] = useState<ConsumedFacts>(NOT_LOADED);
  const customer = user?.role === 'CUSTOMER' ? user.username : null;

  useEffect(() => {
    setFacts(NOT_LOADED);
    if (!consumed || !customer) return;
    let cancelled = false;
    void (async () => {
      try {
        const [history, hold] = await Promise.all([
          api.bookings({ size: HISTORY_PAGE_SIZE }),
          holdId
            ? api.getHold(holdId).then(
                (response) => response.data,
                (error: unknown) => {
                  if (error instanceof ApiError && error.status === 404) return null;
                  throw error;
                },
              )
            : Promise.resolve(null),
        ]);
        if (!cancelled) setFacts({ loaded: true, booking: bookingForSlot(history.items, slotId), hold });
      } catch {
        // Without the facts the page says only what is certain: the admission was used.
        if (!cancelled) setFacts({ loaded: true, booking: null, hold: null });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, slotId, customer, consumed, holdId]);

  return resolveConsumed(facts, now);
}
