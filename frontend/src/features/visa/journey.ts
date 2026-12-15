import type { QueueView } from '../../api/types.ts';
import type { QueueUiState } from '../admission/queueUiState.ts';

export const JOURNEY_STEPS = [
  { id: 'join', label: 'Join the waiting room' },
  { id: 'draw', label: 'Randomized draw' },
  { id: 'admission', label: 'Receive admission' },
  { id: 'reserve', label: 'Reserve your appointment' },
] as const;

export type JourneyStep = (typeof JOURNEY_STEPS)[number]['id'];

/** Which step of the applicant's journey a waiting-room state belongs to; null when none applies. */
export function journeyStep(ui: QueueUiState): JourneyStep | null {
  switch (ui.kind) {
    case 'registration_not_open':
    case 'registration_open':
      return 'join';
    case 'waiting_for_draw':
      return 'draw';
    case 'queue_position_assigned':
    case 'waiting_for_admission':
      return 'admission';
    case 'admitted':
    case 'exclusive_offer':
    case 'entitlement_consumed':
      return 'reserve';
    default:
      return null;
  }
}

/**
 * After the opening window closes, new joiners go to the late band and are admitted in arrival
 * order behind the drawn line, so the join copy must not promise a place in the draw.
 */
export function isLateRegistration(queue: Pick<QueueView, 'windowClosesAt'>, now: Date): boolean {
  const closes = Date.parse(queue.windowClosesAt);
  return !Number.isNaN(closes) && now.getTime() >= closes;
}

/** Fraction (1 → 0) of a window still left; 0 for malformed or zero-length windows. */
export function remainingFraction(startIso: string, endIso: string, now: Date): number {
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return 0;
  return Math.min(1, Math.max(0, (end - now.getTime()) / (end - start)));
}
