import { useEffect, useState } from 'react';
import type { ApiClient } from '../api/client.ts';
import { probeProtectedSale } from '../features/admission/queueProbe.ts';

/**
 * Probes GET /queue for each showtime id (cached). Missing ids stay false until resolved.
 */
export function useProtectedBadges(api: ApiClient, showtimeIds: number[]): Record<number, boolean> {
  const [flags, setFlags] = useState<Record<number, boolean>>({});
  const key = showtimeIds.slice().sort((a, b) => a - b).join(',');

  useEffect(() => {
    let cancelled = false;
    const ids = key ? key.split(',').map(Number) : [];
    if (ids.length === 0) return;

    void (async () => {
      const next: Record<number, boolean> = {};
      await Promise.all(
        ids.map(async (id) => {
          try {
            next[id] = await probeProtectedSale(api, id);
          } catch {
            // Leave unresolved badges off rather than inventing a Fair sale.
            next[id] = false;
          }
        }),
      );
      if (!cancelled) setFlags((previous) => ({ ...previous, ...next }));
    })();

    return () => {
      cancelled = true;
    };
  }, [api, key]);

  return flags;
}
