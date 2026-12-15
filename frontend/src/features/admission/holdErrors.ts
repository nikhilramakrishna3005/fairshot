import { ApiError } from '../../api/client.ts';
import { describeError } from '../../lib/errors.ts';

export interface HoldErrorNotice {
  title: string;
  text: string;
  /** Seat ids reported unavailable when the code is SEATS_UNAVAILABLE. */
  conflictSeatIds?: number[];
}

/**
 * Maps hold / offer acceptance failures to customer-facing copy. Returns null for codes the
 * caller already handles (e.g. ACTIVE_HOLD_EXISTS) so those keep their dedicated UI.
 */
export function describeProtectedHoldError(error: unknown): HoldErrorNotice | null {
  if (!(error instanceof ApiError)) {
    return { title: 'Seats could not be held', text: describeError(error) };
  }

  switch (error.code) {
    case 'ADMISSION_REQUIRED':
      return {
        title: 'Admission required',
        text: 'This showtime uses a Fair sale. Join the waiting room and wait for admission before holding a seat.',
      };
    case 'ADMISSION_EXPIRED':
      return {
        title: 'Your admission expired',
        text: 'The time window to pick a seat ran out. Rejoin the queue if registration is still open.',
      };
    case 'ADMISSION_ALREADY_USED':
      return {
        title: 'Admission already used',
        text: 'This admission was already used for a hold. You cannot hold another seat with it.',
      };
    case 'PROTECTED_SALE_ONE_SEAT':
      return {
        title: 'One seat only',
        text: 'Fair sales allow exactly one seat per admission. Deselect extra seats and try again.',
      };
    case 'OFFER_EXPIRED':
      return {
        title: 'Offer expired',
        text: 'That exclusive seat offer timed out. Stay in the waiting room for the next chance.',
      };
    case 'OFFER_ALREADY_USED':
      return {
        title: 'Offer already accepted',
        text: 'This offer was already turned into a hold. Resume checkout if you still have one.',
      };
    case 'SEATS_UNAVAILABLE': {
      const taken = Array.isArray(error.details?.seatIds) ? (error.details.seatIds as number[]) : [];
      return {
        title: 'Someone just took some of those seats',
        text: 'We removed them from your selection. Pick different seats and try again.',
        conflictSeatIds: taken,
      };
    }
    case 'NETWORK_ERROR':
      return {
        title: 'Connection lost',
        text: describeError(error),
      };
    default:
      if (error.isNetworkError) {
        return { title: 'Connection lost', text: describeError(error) };
      }
      return null;
  }
}
