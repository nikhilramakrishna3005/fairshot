import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, type ApiClient } from '../api/client.ts';
import type { CurrentUser, EntryView, OfferView, QueueView } from '../api/types.ts';
import {
  deriveQueueUiState,
  errorQueueUiState,
  loadingQueueUiState,
  type QueueUiState,
} from '../features/admission/queueUiState.ts';
import { ENTRY_POLL_MS, isDocumentVisible, shouldPollQueueEntry } from '../features/admission/pollPolicy.ts';
import { describeError } from '../lib/errors.ts';
import { useNow } from './useNow.ts';

export type JoinResult = 'joined' | 'needLogin' | 'error';

export interface UseProtectedSaleOptions {
  api: ApiClient;
  showtimeId: number;
  user: CurrentUser | null;
  requestLogin: () => Promise<CurrentUser | null>;
  /** When true, deriveQueueUiState treats the sale as closed. */
  saleClosed?: boolean;
}

export interface ProtectedSaleState {
  /** True once a queue exists; false for FCFS; null while the first probe is in flight. */
  protectedSale: boolean | null;
  queue: QueueView | null;
  entry: EntryView | null;
  offer: OfferView | null;
  ui: QueueUiState;
  now: Date;
  reload: () => void;
  joining: boolean;
  join: () => Promise<JoinResult>;
  error: string | null;
}

async function readOptional<T>(load: () => Promise<T>): Promise<T | null> {
  try {
    return await load();
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/**
 * Probes whether a showtime is protected and, for signed-in customers, keeps entry/offer fresh
 * while they are waiting, admitted, or holding an exclusive offer.
 */
export function useProtectedSale({
  api,
  showtimeId,
  user,
  requestLogin,
  saleClosed = false,
}: UseProtectedSaleOptions): ProtectedSaleState {
  const [queue, setQueue] = useState<QueueView | null>(null);
  const [entry, setEntry] = useState<EntryView | null>(null);
  const [offer, setOffer] = useState<OfferView | null>(null);
  const [protectedSale, setProtectedSale] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [tabVisible, setTabVisible] = useState(isDocumentVisible);
  const generation = useRef(0);

  const nowMs = useNow(1000, protectedSale === true);
  const now = useMemo(() => new Date(nowMs), [nowMs]);

  const reload = useCallback(() => {
    const current = ++generation.current;
    setError(null);
    setProtectedSale(null);
    void (async () => {
      try {
        const nextQueue = await readOptional(() => api.queue(showtimeId));
        if (current !== generation.current) return;
        if (nextQueue === null) {
          setQueue(null);
          setEntry(null);
          setOffer(null);
          setProtectedSale(false);
          return;
        }
        setQueue(nextQueue);
        setProtectedSale(true);

        const customer = user?.role === 'CUSTOMER' ? user : null;
        if (!customer) {
          setEntry(null);
          setOffer(null);
          return;
        }
        const [nextEntry, nextOffer] = await Promise.all([
          readOptional(() => api.myQueueEntry(showtimeId)),
          readOptional(() => api.offer(showtimeId)),
        ]);
        if (current !== generation.current) return;
        setEntry(nextEntry);
        setOffer(nextOffer);
      } catch (caught) {
        if (current !== generation.current) return;
        setError(describeError(caught));
        // Keep protectedSale null on the initial probe failure so the UI can retry without
        // falsely treating the showtime as unprotected FCFS.
      }
    })();
  }, [api, showtimeId, user]);

  useEffect(() => {
    reload();
    return () => {
      generation.current++;
    };
  }, [reload]);

  useEffect(() => {
    const onVisibility = () => setTabVisible(isDocumentVisible());
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Poll entry + offer while the customer is in an active queue state and the tab is visible.
  useEffect(() => {
    if (protectedSale !== true || user?.role !== 'CUSTOMER') return;
    if (!shouldPollQueueEntry(entry) || !tabVisible) return;

    let cancelled = false;
    const tick = async () => {
      if (cancelled || !isDocumentVisible()) return;
      try {
        const [nextEntry, nextOffer] = await Promise.all([
          readOptional(() => api.myQueueEntry(showtimeId)),
          readOptional(() => api.offer(showtimeId)),
        ]);
        if (cancelled) return;
        setEntry(nextEntry);
        setOffer(nextOffer);
        setError(null);
      } catch (caught) {
        if (cancelled) return;
        setError(describeError(caught));
      }
    };

    const timer = setInterval(() => {
      void tick();
    }, ENTRY_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [api, showtimeId, protectedSale, user?.role, entry?.status, tabVisible]);

  const join = useCallback(async (): Promise<JoinResult> => {
    setError(null);
    let account = user;
    if (!account) {
      account = await requestLogin();
      if (!account) return 'needLogin';
    }
    if (account.role !== 'CUSTOMER') {
      setError('Theater admin accounts cannot join a Fair sale queue. Sign in as a customer.');
      return 'error';
    }
    setJoining(true);
    try {
      const response = await api.joinQueue(showtimeId);
      setEntry(response.data);
      setOffer(null);
      return 'joined';
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) {
        const again = await requestLogin();
        if (!again) return 'needLogin';
        try {
          const response = await api.joinQueue(showtimeId);
          setEntry(response.data);
          setOffer(null);
          return 'joined';
        } catch (retryError) {
          setError(describeError(retryError));
          return 'error';
        }
      }
      setError(describeError(caught));
      return 'error';
    } finally {
      setJoining(false);
    }
  }, [api, showtimeId, user, requestLogin]);

  const ui = useMemo((): QueueUiState => {
    if (protectedSale === null) {
      return error ? errorQueueUiState(error) : loadingQueueUiState();
    }
    return deriveQueueUiState(queue, entry, offer, now, { saleClosed });
  }, [error, protectedSale, queue, entry, offer, now, saleClosed]);

  return {
    protectedSale,
    queue,
    entry,
    offer,
    ui,
    now,
    reload,
    joining,
    join,
    error,
  };
}
