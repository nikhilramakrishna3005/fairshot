import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Armchair, RefreshCw } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { ApiError } from '../api/client.ts';
import type { SeatMapEntry } from '../api/types.ts';
import { describeProtectedHoldError } from '../features/admission/holdErrors.ts';
import {
  canSelectAnother,
  markUnavailable,
  maxSeatsForSale,
  reconcileSelection,
  selectedSeats,
  total,
} from '../features/seats/selection.ts';
import { useAsync } from '../hooks/useAsync.ts';
import { useProtectedSale } from '../hooks/useProtectedSale.ts';
import { describeError } from '../lib/errors.ts';
import { price, seatList } from '../lib/format.ts';
import { WaitingRoom } from '../components/WaitingRoom.tsx';
import { SeatLegend, SeatMap } from '../components/SeatMap.tsx';
import { ShowtimeSummary } from '../components/ShowtimeSummary.tsx';
import { Button, ButtonLink } from '../components/ui/Button.tsx';
import { StateMessage } from '../components/ui/StateMessage.tsx';
import { useAuth } from '../state/AuthContext.tsx';
import { useCheckoutSessions } from '../state/CheckoutContext.tsx';

const REFRESH_MS = 15_000;

type Notice =
  | { kind: 'error' | 'warning' | 'info'; title: string; text: string }
  | { kind: 'existing-hold'; holdId: string; resumable: boolean };

export function SeatsPage() {
  const showtimeId = Number(useParams().showtimeId);
  const navigate = useNavigate();
  const { api, user, requestLogin } = useAuth();
  const { sessions, saveSession, dropSession } = useCheckoutSessions();
  const detail = useAsync(() => api.showtime(showtimeId), [api, showtimeId]);
  const seatMap = useAsync(() => api.seatMap(showtimeId), [api, showtimeId]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [notice, setNotice] = useState<Notice | null>(null);
  const [holding, setHolding] = useState(false);
  const [acceptingOffer, setAcceptingOffer] = useState(false);
  const [conflicts, setConflicts] = useState<number[]>([]);

  const closed = seatMap.data?.showtimeStatus === 'CANCELLED' || detail.data?.status === 'CANCELLED';
  const sale = useProtectedSale({
    api,
    showtimeId,
    user,
    requestLogin,
    saleClosed: closed,
  });
  const protectedSale = sale.protectedSale === true;
  const admitted = sale.ui.kind === 'admitted';
  const exclusiveOffer = sale.ui.kind === 'exclusive_offer';
  // Unprotected FCFS only; while the queue probe is in flight, keep the map locked.
  const canSelectSeats = sale.protectedSale === false || admitted;
  const seatCap = maxSeatsForSale(protectedSale);
  const offeredSeatId = exclusiveOffer && sale.ui.kind === 'exclusive_offer' ? sale.ui.seatId : null;

  const seats = useMemo(() => markUnavailable(seatMap.data?.seats ?? [], conflicts), [seatMap.data, conflicts]);
  const chosen = useMemo(() => selectedSeats(selected, seats), [selected, seats]);

  // Availability is live: refresh periodically while the tab is visible.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !holding && !acceptingOffer) seatMap.reload();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [seatMap.reload, holding, acceptingOffer]);

  // A fresh seat map supersedes locally recorded conflicts; seats taken meanwhile are deselected.
  useEffect(() => {
    if (seatMap.status !== 'success') return;
    setConflicts([]);
    setSelected((current) => {
      const { kept, lost } = reconcileSelection(current, seatMap.data.seats);
      if (lost.length > 0) {
        setNotice({
          kind: 'warning',
          title: 'Some seats were just taken',
          text: `${seatList(lost)} ${lost.length === 1 ? 'is' : 'are'} no longer available and ${lost.length === 1 ? 'was' : 'were'} removed from your selection.`,
        });
      }
      return lost.length > 0 ? kept : current;
    });
  }, [seatMap.status, seatMap.data]);

  // Protected sales only allow selection while admitted; clear leftovers when that window ends.
  useEffect(() => {
    if (protectedSale && !admitted) {
      setSelected(new Set());
    }
  }, [protectedSale, admitted]);

  const toggle = useCallback(
    (seat: SeatMapEntry) => {
      if (!canSelectSeats) return;
      setSelected((current) => {
        const next = new Set(current);
        if (next.has(seat.seatId)) {
          next.delete(seat.seatId);
        } else if (!canSelectAnother(next.size, protectedSale)) {
          setNotice({
            kind: 'info',
            title: protectedSale ? 'One seat on a Fair sale' : `Up to ${seatCap} seats per booking`,
            text: protectedSale
              ? 'Fair sales allow exactly one seat. Deselect it to choose another.'
              : 'Deselect a seat to choose another.',
          });
          return current;
        } else {
          next.add(seat.seatId);
        }
        setNotice((previous) => (previous?.kind === 'info' ? null : previous));
        return next;
      });
    },
    [canSelectSeats, protectedSale, seatCap],
  );

  const hold = async () => {
    if (!detail.data || chosen.length === 0) return;
    if (protectedSale && sale.ui.kind !== 'admitted') {
      setNotice({
        kind: 'error',
        title: 'Admission required',
        text: 'Wait for admission in the waiting room before holding a seat.',
      });
      return;
    }
    setNotice(null);
    let account = user ?? (await requestLogin());
    if (!account) return;
    if (account.role !== 'CUSTOMER') {
      setNotice({
        kind: 'error',
        title: 'Customer account required',
        text: 'Theater admin accounts cannot buy tickets. Sign out and sign in as a customer.',
      });
      return;
    }
    setHolding(true);
    const admissionId = sale.ui.kind === 'admitted' ? sale.ui.admissionId : undefined;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const sentAt = Date.now();
          const response = await api.createHold(
            showtimeId,
            chosen.map((seat) => seat.seatId),
            admissionId,
          );
          const receivedAt = Date.now();
          // The Date header is truncated to whole seconds; +500 ms is the expected truncation.
          const skewMs = response.serverDate ? response.serverDate.getTime() + 500 - (sentAt + receivedAt) / 2 : 0;
          saveSession({
            hold: response.data,
            showtime: detail.data,
            seats: chosen,
            skewMs,
            ownerUsername: account.username,
          });
          navigate(`/checkout/${response.data.holdId}`);
          return;
        } catch (error) {
          if (error instanceof ApiError && error.status === 401 && attempt === 0) {
            account = await requestLogin();
            if (!account) return;
            continue;
          }
          handleHoldError(error, account.username);
          sale.reload();
          return;
        }
      }
    } finally {
      setHolding(false);
    }
  };

  const acceptExclusiveOffer = async () => {
    if (!detail.data || sale.ui.kind !== 'exclusive_offer') return;
    setNotice(null);
    let account = user ?? (await requestLogin());
    if (!account) return;
    if (account.role !== 'CUSTOMER') {
      setNotice({
        kind: 'error',
        title: 'Customer account required',
        text: 'Theater admin accounts cannot buy tickets.',
      });
      return;
    }
    setAcceptingOffer(true);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const sentAt = Date.now();
          const response = await api.acceptOffer(showtimeId);
          const receivedAt = Date.now();
          const skewMs = response.serverDate ? response.serverDate.getTime() + 500 - (sentAt + receivedAt) / 2 : 0;
          const heldSeats = seats.filter((seat) => response.data.seatIds.includes(seat.seatId));
          saveSession({
            hold: response.data,
            showtime: detail.data,
            seats: heldSeats,
            skewMs,
            ownerUsername: account.username,
          });
          navigate(`/checkout/${response.data.holdId}`);
          return;
        } catch (error) {
          if (error instanceof ApiError && error.status === 401 && attempt === 0) {
            account = await requestLogin();
            if (!account) return;
            continue;
          }
          handleHoldError(error, account.username);
          sale.reload();
          return;
        }
      }
    } finally {
      setAcceptingOffer(false);
    }
  };

  const handleHoldError = (error: unknown, username: string) => {
    if (!(error instanceof ApiError)) {
      setNotice({ kind: 'error', title: 'Seats could not be held', text: describeError(error) });
      return;
    }

    const protectedNotice = describeProtectedHoldError(error);
    if (protectedNotice) {
      if (protectedNotice.conflictSeatIds?.length) {
        setConflicts(protectedNotice.conflictSeatIds);
        setSelected((current) => new Set([...current].filter((id) => !protectedNotice.conflictSeatIds!.includes(id))));
        seatMap.reload();
      }
      setNotice({
        kind: error.code === 'SEATS_UNAVAILABLE' ? 'warning' : 'error',
        title: protectedNotice.title,
        text: protectedNotice.text,
      });
      return;
    }

    switch (error.code) {
      case 'ACTIVE_HOLD_EXISTS': {
        const holdId = typeof error.details?.holdId === 'string' ? error.details.holdId : null;
        const session = holdId ? sessions[holdId] : undefined;
        if (holdId) {
          setNotice({ kind: 'existing-hold', holdId, resumable: session?.ownerUsername === username });
        } else {
          setNotice({
            kind: 'warning',
            title: 'You already have seats on hold',
            text: 'Your earlier hold for this showtime is still active. Try again in a moment.',
          });
        }
        return;
      }
      case 'SHOWTIME_CLOSED':
        setNotice({
          kind: 'error',
          title: 'This showtime is closed',
          text: 'It has started or was cancelled, so seats can no longer be held.',
        });
        return;
      case 'SEATS_BUSY':
        setNotice({
          kind: 'warning',
          title: 'Those seats are busy right now',
          text: 'Another booking is in progress for them. Try again in a moment.',
        });
        return;
      case 'FORBIDDEN':
        setNotice({
          kind: 'error',
          title: 'Customer account required',
          text: 'Theater admin accounts cannot buy tickets.',
        });
        return;
      default:
        setNotice({ kind: 'error', title: 'Seats could not be held', text: describeError(error) });
    }
  };

  const releaseAndRetry = async (holdId: string) => {
    setHolding(true);
    try {
      await api.releaseHold(holdId);
      dropSession(holdId);
    } catch (error) {
      setHolding(false);
      const text =
        error instanceof ApiError && error.code === 'PAYMENT_IN_PROGRESS'
          ? 'A payment for your earlier hold is still being processed. Return to it to see the result.'
          : describeError(error);
      setNotice({ kind: 'error', title: 'Your earlier hold could not be released', text });
      return;
    }
    setHolding(false);
    await hold();
  };

  if (detail.data?.reservationDomain === 'VISA') {
    return <Navigate to={`/appointments/${showtimeId}`} replace />;
  }

  if (detail.status === 'error' || (seatMap.status === 'error' && !seatMap.data)) {
    const notFound = detail.error instanceof ApiError && detail.error.status === 404;
    return (
      <div className="mx-auto max-w-3xl px-4 py-20">
        <StateMessage
          block
          tone={notFound ? 'info' : 'error'}
          title={notFound ? 'Showtime not found' : 'Seats could not be loaded'}
          testId="seat-error"
          action={
            notFound ? (
              <ButtonLink to="/movies">Browse movies</ButtonLink>
            ) : (
              <Button
                onClick={() => {
                  detail.reload();
                  seatMap.reload();
                }}
              >
                Try again
              </Button>
            )
          }
        >
          {notFound ? 'This showtime does not exist.' : describeError(detail.error ?? seatMap.error)}
        </StateMessage>
      </div>
    );
  }

  const amount = total(chosen);
  const adminViewer = user?.role === 'THEATER_ADMIN';
  const showMap = !exclusiveOffer || Boolean(seatMap.data);
  const mapDisabled = closed || holding || acceptingOffer || adminViewer || !canSelectSeats;

  return (
    <div className="mx-auto max-w-7xl px-4 pt-6 pb-32 sm:px-6 lg:pb-16">
      <Link
        to={
          detail.data
            ? `/movies/${detail.data.movie.id}?city=${detail.data.theater.city.id}&date=${detail.data.localDate}`
            : '/movies'
        }
        className="inline-flex items-center gap-1.5 rounded text-sm text-mist-400 hover:text-mist-50"
      >
        <ArrowLeft className="size-4" aria-hidden /> Showtimes
      </Link>
      <h1 className="mt-3 font-display text-3xl font-semibold tracking-tight text-mist-50 sm:text-4xl">
        {protectedSale ? 'Fair sale seats' : 'Choose your seats'}
      </h1>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_22rem]">
        <section aria-label="Seat map" className="surface min-w-0 p-4 sm:p-8">
          {seatMap.data && detail.data && showMap ? (
            <>
              {closed && (
                <div className="mb-6">
                  <StateMessage tone="warning" title="This showtime was cancelled" testId="showtime-cancelled">
                    Seats can no longer be held.
                  </StateMessage>
                </div>
              )}
              {protectedSale && !admitted && !exclusiveOffer && !closed && (
                <div className="mb-6">
                  <StateMessage tone="info" title="Seat selection unlocks after admission">
                    Join the waiting room first. You can pick one seat once you are admitted.
                  </StateMessage>
                </div>
              )}
              <SeatMap
                seats={seats}
                selected={selected}
                onToggle={toggle}
                disabled={mapDisabled}
                offeredSeatId={offeredSeatId}
              />
              <div className="mt-8 flex flex-col items-center gap-4">
                <SeatLegend prices={detail.data.prices} />
                <button
                  type="button"
                  onClick={seatMap.reload}
                  className="inline-flex items-center gap-1.5 rounded text-xs text-mist-500 hover:text-mist-200"
                >
                  <RefreshCw className={`size-3.5 ${seatMap.status === 'loading' ? 'animate-spin' : ''}`} aria-hidden />
                  Availability refreshes automatically
                </button>
              </div>
            </>
          ) : exclusiveOffer ? (
            <div className="flex min-h-64 flex-col items-center justify-center text-center">
              <p className="font-display text-2xl text-mist-50">Exclusive offer ready</p>
              <p className="mt-2 max-w-sm text-sm text-mist-400">
                Accept the offer in the waiting room to hold the reserved seat and continue to checkout.
              </p>
            </div>
          ) : (
            <div className="space-y-3" aria-busy>
              <div className="skeleton mx-auto mb-8 h-2 w-80" />
              {[0, 1, 2, 3, 4, 5].map((row) => (
                <div key={row} className="skeleton mx-auto h-8 w-full max-w-xl" />
              ))}
            </div>
          )}
        </section>

        <aside className="min-w-0 space-y-4 lg:sticky lg:top-20 lg:self-start">
          <div className="surface p-5">
            {detail.data ? <ShowtimeSummary showtime={detail.data} /> : <div className="skeleton h-28" />}
          </div>

          {sale.ui.kind !== 'unprotected' && (
            <WaitingRoom
              ui={sale.ui}
              now={sale.now}
              joining={sale.joining}
              error={sale.error}
              onJoin={() => void sale.join()}
              onAcceptOffer={() => void acceptExclusiveOffer()}
              acceptingOffer={acceptingOffer}
              onRetry={sale.reload}
            />
          )}

          {!exclusiveOffer && (
            <div className="surface p-5" data-testid="selected-seat-summary">
              <p className="eyebrow">Your seats</p>
              <AnimatePresence mode="popLayout" initial={false}>
                {chosen.length === 0 ? (
                  <motion.p
                    key="none"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="mt-3 flex items-center gap-2 text-sm text-mist-500"
                  >
                    <Armchair className="size-4" aria-hidden />{' '}
                    {canSelectSeats
                      ? 'Tap a seat on the map to select it.'
                      : 'Waiting room admission unlocks seat selection.'}
                  </motion.p>
                ) : (
                  <motion.ul
                    key="list"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="mt-3 space-y-2 text-sm"
                  >
                    {chosen.map((seat) => (
                      <li key={seat.seatId} className="flex justify-between">
                        <span className="text-mist-50">
                          {seat.rowLabel}
                          {seat.seatNumber}{' '}
                          <span className="text-mist-500">
                            · {seat.category === 'PREMIUM' ? 'Premium' : 'Standard'}
                          </span>
                        </span>
                        <span>{price(seat.price)}</span>
                      </li>
                    ))}
                  </motion.ul>
                )}
              </AnimatePresence>
              <div className="mt-4 flex items-baseline justify-between border-t border-ink-700 pt-4">
                <span className="text-sm text-mist-400">Total</span>
                <span data-testid="total-price" className="font-display text-2xl font-semibold text-mist-50">
                  {price(amount)}
                </span>
              </div>
            </div>
          )}

          {notice && (
            <NoticePanel
              notice={notice}
              busy={holding}
              onResume={(holdId) => navigate(`/checkout/${holdId}`)}
              onRelease={releaseAndRetry}
            />
          )}

          {adminViewer ? (
            <StateMessage title="Theater admins cannot hold seats" testId="admin-cannot-hold">
              This map is for checking availability. Sign out and sign in as a customer to book tickets.
            </StateMessage>
          ) : exclusiveOffer ? null : (
            <div className="fixed inset-x-0 bottom-0 z-20 border-t border-ink-700 bg-ink-950/90 p-4 backdrop-blur-xl lg:static lg:border-0 lg:bg-transparent lg:p-0">
              <Button
                size="lg"
                className="w-full"
                onClick={hold}
                loading={holding}
                disabled={chosen.length === 0 || closed || !canSelectSeats}
                data-testid="continue-button"
                icon={<ArrowRight className="size-4" aria-hidden />}
              >
                {chosen.length === 0
                  ? 'Select seats'
                  : `Hold ${chosen.length} ${chosen.length === 1 ? 'seat' : 'seats'} · ${price(amount)}`}
              </Button>
              <p className="mt-2 hidden text-center text-xs text-mist-500 lg:block">
                {protectedSale
                  ? 'Fair sales hold one seat for 8 minutes while you pay.'
                  : user
                    ? 'Seats are held for 8 minutes while you pay.'
                    : 'You will be asked to sign in. Seats are held for 8 minutes.'}
              </p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function NoticePanel({
  notice,
  busy,
  onResume,
  onRelease,
}: {
  notice: Notice;
  busy: boolean;
  onResume: (holdId: string) => void;
  onRelease: (holdId: string) => void;
}) {
  if (notice.kind === 'existing-hold') {
    return (
      <StateMessage
        tone="warning"
        title="You already have seats on hold"
        testId="seat-error"
        action={
          <>
            {notice.resumable && (
              <Button size="sm" onClick={() => onResume(notice.holdId)}>
                Resume checkout
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              loading={busy}
              onClick={() => onRelease(notice.holdId)}
              data-testid="release-existing-hold"
            >
              Release it and hold these seats
            </Button>
          </>
        }
      >
        You have an active hold for this showtime. Resume it, or release it to hold your new selection.
      </StateMessage>
    );
  }
  return (
    <StateMessage tone={notice.kind} title={notice.title} testId="seat-error">
      {notice.text}
    </StateMessage>
  );
}
