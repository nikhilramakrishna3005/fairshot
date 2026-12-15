import type { EntryView, OfferView, QueueView } from '../../api/types.ts';

/**
 * UI-facing admission lifecycle. Derived only from queue/entry/offer payloads and wall time —
 * never invents rank or position values the server omitted.
 */
export type QueueUiState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'unprotected' }
  | { kind: 'registration_not_open'; opensAt: string }
  | { kind: 'registration_open'; opensAt: string; windowClosesAt: string }
  | { kind: 'waiting_for_draw'; band: EntryView['band']; joinedAt: string }
  | {
      kind: 'queue_position_assigned';
      band: EntryView['band'];
      rank: number | null;
      position: number | null;
    }
  | {
      kind: 'waiting_for_admission';
      band: EntryView['band'];
      rank: number | null;
      position: number | null;
    }
  | { kind: 'admitted'; admissionId: string; expiresAt: string }
  | { kind: 'exclusive_offer'; seatId: number; expiresAt: string; entryStatus: OfferView['entryStatus'] }
  | { kind: 'offer_or_admission_expired' }
  | { kind: 'entitlement_consumed' }
  | { kind: 'sale_closed' };

export interface QueueUiOptions {
  /** True when the showtime is cancelled or the queue is known CLOSED. */
  saleClosed?: boolean;
}

export function loadingQueueUiState(): QueueUiState {
  return { kind: 'loading' };
}

export function errorQueueUiState(message: string): QueueUiState {
  return { kind: 'error', message };
}

function isLive(expiresAt: string, now: Date): boolean {
  const expiry = Date.parse(expiresAt);
  return !Number.isNaN(expiry) && expiry > now.getTime();
}

/**
 * Derives the customer-facing queue panel state.
 *
 * {@code queue === null} means the showtime is unprotected (FCFS). Live offers take precedence
 * over a still-valid admission so a fallback seat is shown while the admission clock also runs.
 */
export function deriveQueueUiState(
  queue: QueueView | null,
  entry: EntryView | null,
  offer: OfferView | null,
  now: Date,
  options: QueueUiOptions = {},
): QueueUiState {
  if (queue === null) return { kind: 'unprotected' };

  if (options.saleClosed || entry?.status === 'CLOSED') {
    return { kind: 'sale_closed' };
  }

  const liveOffer = offer && isLive(offer.expiresAt, now) ? offer : null;
  if (liveOffer) {
    return {
      kind: 'exclusive_offer',
      seatId: liveOffer.seatId,
      expiresAt: liveOffer.expiresAt,
      entryStatus: liveOffer.entryStatus,
    };
  }

  if (entry?.status === 'CONSUMED') return { kind: 'entitlement_consumed' };

  if (entry?.status === 'FORFEITED') return { kind: 'offer_or_admission_expired' };

  if (entry?.status === 'ADMITTED') {
    const grant = entry.admission;
    if (grant && isLive(grant.expiresAt, now)) {
      return { kind: 'admitted', admissionId: grant.admissionId, expiresAt: grant.expiresAt };
    }
    return { kind: 'offer_or_admission_expired' };
  }

  if (entry?.status === 'OFFERED') {
    // Status says OFFERED but the GET returned no live offer (expired or already moved on).
    return { kind: 'offer_or_admission_expired' };
  }

  if (entry?.status === 'WAITING') {
    if (!entry.drawCompleted && entry.rank === null) {
      return { kind: 'waiting_for_draw', band: entry.band, joinedAt: entry.joinedAt };
    }
    // At the front of the line: the next admission the allocator will issue.
    if (entry.position === 1) {
      return {
        kind: 'waiting_for_admission',
        band: entry.band,
        rank: entry.rank,
        position: entry.position,
      };
    }
    if (entry.rank !== null) {
      return {
        kind: 'queue_position_assigned',
        band: entry.band,
        rank: entry.rank,
        position: entry.position,
      };
    }
    // Draw done but rank not yet visible on this poll (allocator in flight).
    return {
      kind: 'waiting_for_admission',
      band: entry.band,
      rank: entry.rank,
      position: entry.position,
    };
  }

  if (now.getTime() < Date.parse(queue.opensAt)) {
    return { kind: 'registration_not_open', opensAt: queue.opensAt };
  }

  return {
    kind: 'registration_open',
    opensAt: queue.opensAt,
    windowClosesAt: queue.windowClosesAt,
  };
}
