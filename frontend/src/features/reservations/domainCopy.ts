import type { ReservationDomain } from '../../api/types.ts';
import type { PaymentOutcome } from '../checkout/paymentFlow.ts';

/**
 * Shown on every visa page and on appointment checkout, confirmation and history, next to the
 * backend's own disclaimer where one is available.
 */
export const VISA_INDEPENDENCE_NOTICE =
  'FairShot is an independent simulation of fair-access reservation technology. It is not affiliated with the U.S. ' +
  'Department of State, any U.S. embassy or consulate, or any official visa scheduling provider. No real ' +
  'appointments are created.';

/** Follows the backend disclaimer, which already states independence, so the notice does not repeat it. */
export const VISA_NOT_OFFICIAL_NOTICE =
  'It is not an official visa scheduling provider, and no real appointments are created.';

export const VISA_PRIVACY_NOTICE =
  'FairShot never asks for passport numbers, DS-160 confirmation numbers or other immigration documents. Do not ' +
  'enter them anywhere.';

export const VISA_PAYMENT_NOTICE =
  'This payment step is a FairShot simulation of scarce-slot checkout. It is not an official visa fee or payment ' +
  'procedure, and no real money moves.';

/**
 * Reads the persisted domain from an API entity (showtime, hold or booking). Absent means an older
 * payload, which can only be a movie.
 */
export function domainOf(source: { reservationDomain?: ReservationDomain | null } | null | undefined): ReservationDomain {
  return source?.reservationDomain === 'VISA' ? 'VISA' : 'MOVIE';
}

export interface ReservationCopy {
  domain: ReservationDomain;
  /** "ticket" / "appointment" */
  itemNoun: string;
  unitName: (unit: { rowLabel: string; seatNumber: number }) => string;
  holdCountdownLabel: string;
  holdExplainer: string;
  checkoutEyebrow: string;
  checkoutTitle: string;
  chooseAgain: string;
  releaseButton: string;
  releaseErrorTitle: string;
  alreadyBooked: string;
  paymentSucceeded: string;
  declinedSuffix: string;
  expiredLocally: string;
  tooLate: string;
  holdConverted: string;
  holdExpired: string;
  holdReleased: string;
  /** Where "choose again" leads for a showtime or slot id. */
  againPath: (showtimeId: number) => string;
}

const MOVIE: ReservationCopy = {
  domain: 'MOVIE',
  itemNoun: 'ticket',
  unitName: (seat) => `Seat ${seat.rowLabel}${seat.seatNumber}`,
  holdCountdownLabel: 'Seats held for',
  holdExplainer:
    'Your seats are reserved for you until the timer runs out. If it does, they are released and no payment is taken.',
  checkoutEyebrow: 'Checkout',
  checkoutTitle: 'Confirm and pay',
  chooseAgain: 'Choose seats again',
  releaseButton: 'Release seats and go back',
  releaseErrorTitle: 'Seats were not released',
  alreadyBooked: 'These seats were already booked with this hold.',
  paymentSucceeded: 'Opening your ticket…',
  declinedSuffix: 'Your seats are still held; choose an outcome and try again.',
  expiredLocally: 'The seats were released and no payment was taken.',
  tooLate: 'A payment needs at least a minute on the hold. Choose your seats again to start a fresh hold.',
  holdConverted: 'This hold was already converted into a booking. Open My reservations to see it.',
  holdExpired: 'This hold has expired. The seats are available again on the seat map.',
  holdReleased: 'This hold was released. Pick seats again from the seat map.',
  againPath: (showtimeId) => `/showtimes/${showtimeId}/seats`,
};

const VISA: ReservationCopy = {
  domain: 'VISA',
  itemNoun: 'appointment',
  unitName: (unit) => `Interview slot ${unit.seatNumber}`,
  holdCountdownLabel: 'Appointment held for',
  holdExplainer:
    'This interview slot is reserved for you alone until the timer runs out. If it does, it goes to the next ' +
    'person in line and no payment is taken.',
  checkoutEyebrow: 'Simulated appointment checkout',
  checkoutTitle: 'Confirm your appointment',
  chooseAgain: 'Choose an appointment again',
  releaseButton: 'Release appointment and go back',
  releaseErrorTitle: 'The appointment was not released',
  alreadyBooked: 'This appointment was already confirmed with this hold.',
  paymentSucceeded: 'Opening your appointment…',
  declinedSuffix: 'Your interview slot is still held; choose an outcome and try again.',
  expiredLocally: 'The interview slot was released and no payment was taken.',
  tooLate: 'A payment needs at least a minute on the hold. Choose an appointment again to start a fresh hold.',
  holdConverted: 'This hold was already converted into a confirmed appointment. Open My reservations to see it.',
  holdExpired: 'This hold has expired, and the interview slot went back to the waiting room.',
  holdReleased: 'This hold was released. Choose an appointment again.',
  againPath: (slotId) => `/appointments/${slotId}`,
};

export function copyFor(domain: ReservationDomain): ReservationCopy {
  return domain === 'VISA' ? VISA : MOVIE;
}

const VISA_BLOCKED: Record<string, string> = {
  TOO_MANY_ATTEMPTS: 'This hold has reached its limit of payment attempts. Release it and choose an appointment again.',
  HOLD_TOO_CLOSE_TO_EXPIRY: 'Too little time is left on this hold to start a payment safely. Choose an appointment again.',
  FORBIDDEN: 'Admin accounts cannot reserve appointments. Sign in with a customer account.',
};

/**
 * The customer-facing message for a payment outcome. The outcome itself (and every decision
 * made from it) is identical across domains; only wording that names seats or tickets changes.
 */
export function outcomeMessage(outcome: PaymentOutcome, domain: ReservationDomain): string {
  if (outcome.kind === 'succeeded' || outcome.kind === 'pending') return '';
  if (domain !== 'VISA') return outcome.message;
  switch (outcome.kind) {
    case 'expired':
      return 'Your hold expired and the interview slot was released. No payment was taken.';
    case 'blocked':
      return VISA_BLOCKED[outcome.code] ?? outcome.message;
    case 'ambiguous':
      return outcome.code === 'SEATS_BUSY'
        ? 'This interview slot is busy for a moment. Try again; you will not be charged twice.'
        : outcome.message;
    default:
      return outcome.message;
  }
}
