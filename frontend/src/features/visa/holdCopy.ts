import { ApiError } from '../../api/client.ts';
import { describeError } from '../../lib/errors.ts';

export interface VisaHoldNotice {
  tone: 'error' | 'warning';
  title: string;
  text: string;
  /** True when inventory changed under the applicant and should be reloaded. */
  inventoryChanged?: boolean;
}

/**
 * Appointment wording for hold and offer-acceptance failures (the codes are the same as on the
 * movie seat map). Returns null for ACTIVE_HOLD_EXISTS, which has its own resume/release UI.
 */
export function describeVisaHoldError(error: unknown): VisaHoldNotice | null {
  if (!(error instanceof ApiError)) {
    return { tone: 'error', title: 'The appointment could not be reserved', text: describeError(error) };
  }
  if (error.isNetworkError) {
    return { tone: 'error', title: 'Connection lost', text: describeError(error) };
  }
  switch (error.code) {
    case 'ACTIVE_HOLD_EXISTS':
      return null;
    case 'ADMISSION_REQUIRED':
      return {
        tone: 'error',
        title: 'Admission required',
        text: 'This release is protected. Join the waiting room and wait for admission before reserving.',
      };
    case 'ADMISSION_EXPIRED':
      return {
        tone: 'error',
        title: 'Your admission expired',
        text: 'The time to choose an interview slot ran out before a reservation was made.',
      };
    case 'ADMISSION_ALREADY_USED':
      return {
        tone: 'error',
        title: 'Admission already used',
        text: 'This admission already reserved an interview slot. Continue to checkout from My reservations if it is still held.',
      };
    case 'PROTECTED_SALE_ONE_SEAT':
      return { tone: 'error', title: 'One interview slot per admission', text: 'Choose a single interview slot and try again.' };
    case 'OFFER_EXPIRED':
      return {
        tone: 'warning',
        title: 'Offer expired',
        text: 'That exclusive offer timed out, so the interview slot moved to the next person in line.',
      };
    case 'OFFER_ALREADY_USED':
      return { tone: 'warning', title: 'Offer already accepted', text: 'This offer was already turned into a reservation hold.' };
    case 'SEATS_UNAVAILABLE':
      return {
        tone: 'warning',
        title: 'That interview slot was just taken',
        text: 'Availability has been refreshed. Choose another open interview slot while your admission lasts.',
        inventoryChanged: true,
      };
    case 'SEATS_BUSY':
      return {
        tone: 'warning',
        title: 'That interview slot is busy',
        text: 'Another reservation is being processed for it. Try again in a moment.',
        inventoryChanged: true,
      };
    case 'SHOWTIME_CLOSED':
      return { tone: 'error', title: 'This appointment time is closed', text: 'It has started or was withdrawn, so it can no longer be reserved.' };
    case 'FORBIDDEN':
      return { tone: 'error', title: 'Customer account required', text: 'Admin accounts cannot reserve appointments.' };
    default:
      return { tone: 'error', title: 'The appointment could not be reserved', text: describeError(error) };
  }
}
