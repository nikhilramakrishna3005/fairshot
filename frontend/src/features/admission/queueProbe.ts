import { ApiError, type ApiClient } from '../../api/client.ts';

/** In-memory cache of queue probes for the current page session (true = protected). */
const cache = new Map<number, boolean>();

/**
 * Returns whether the showtime has an admission queue. 404 means unprotected FCFS.
 * Results are cached per showtime id for the lifetime of the page.
 */
export async function probeProtectedSale(api: ApiClient, showtimeId: number): Promise<boolean> {
  const cached = cache.get(showtimeId);
  if (cached !== undefined) return cached;
  try {
    await api.queue(showtimeId);
    cache.set(showtimeId, true);
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      cache.set(showtimeId, false);
      return false;
    }
    throw error;
  }
}

/** Marks a showtime as protected after a successful admin protect call. */
export function rememberProtectedSale(showtimeId: number): void {
  cache.set(showtimeId, true);
}

/** Test helper — clears the probe cache. */
export function clearProtectedSaleCache(): void {
  cache.clear();
}
