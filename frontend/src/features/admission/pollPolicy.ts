import type { EntryView } from '../../api/types.ts';

/** How often to refresh queue entry and offer while the customer is in an active queue state. */
export const ENTRY_POLL_MS = 2_500;

/**
 * Entry/offer polling is only useful while the customer can still move forward in the queue.
 * Null entry (not joined) and terminal statuses stop the interval.
 */
export function shouldPollQueueEntry(entry: EntryView | null): boolean {
  if (!entry) return false;
  return entry.status === 'WAITING' || entry.status === 'ADMITTED' || entry.status === 'OFFERED';
}

/** True when the document is visible (or when there is no document, e.g. in Node tests). */
export function isDocumentVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState === 'visible';
}
