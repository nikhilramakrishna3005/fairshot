import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, CircleCheck, RefreshCw } from 'lucide-react';
import { motion } from 'motion/react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError } from '../api/client.ts';
import type { VisaUnit } from '../api/types.ts';
import { useAuth } from '../state/AuthContext.tsx';
import { useCheckoutSessions } from '../state/CheckoutContext.tsx';
import { useAsync } from '../hooks/useAsync.ts';
import { useProtectedSale } from '../hooks/useProtectedSale.ts';
import { availabilityLabel, countAvailability, interviewSlotName, unitNumber } from '../features/visa/availability.ts';
import { describeVisaHoldError } from '../features/visa/holdCopy.ts';
import { displayCode, factsFromShowtime, factsFromSlot, unitAsSeat, unitStatusLabel } from '../features/visa/labels.ts';
import { slotDate, slotTimeRange } from '../features/visa/time.ts';
import { VISA_PAYMENT_NOTICE } from '../features/reservations/domainCopy.ts';
import { describeError } from '../lib/errors.ts';
import { price } from '../lib/format.ts';
import { AppointmentSummary } from '../components/visa/AppointmentSummary.tsx';
import { SimulatedTag, VisaNotice } from '../components/visa/VisaNotice.tsx';
import { VisaWaitingRoom } from '../components/visa/VisaWaitingRoom.tsx';
import { Button, ButtonLink } from '../components/ui/Button.tsx';
import { StateMessage } from '../components/ui/StateMessage.tsx';

const INVENTORY_REFRESH_MS = 10_000;

type Notice =
  | { kind: 'error' | 'warning'; title: string; text: string }
  | { kind: 'existing-hold'; holdId: string; resumable: boolean };

function unitName(unit: Pick<VisaUnit, 'label'>): string {
  return interviewSlotName(unitNumber(unit.label), unit.label);
}

function skewOf(serverDate: Date | null, sentAt: number, receivedAt: number): number {
  // The Date header is truncated to whole seconds; +500 ms is the expected truncation.
  return serverDate ? serverDate.getTime() + 500 - (sentAt + receivedAt) / 2 : 0;
}

export function AppointmentSlotPage() {
  const slotId = Number(useParams().slotId);
  if (!Number.isSafeInteger(slotId) || slotId <= 0) {
    return <SlotMissing />;
  }
  return <AppointmentSlot key={slotId} slotId={slotId} />;
}

function SlotMissing() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-20">
      <StateMessage block title="Appointment not found" testId="slot-not-found" action={<ButtonLink to="/appointments">Find appointments</ButtonLink>}>
        This appointment time does not exist or is not part of the visa demo.
      </StateMessage>
    </div>
  );
}

function AppointmentSlot({ slotId }: { slotId: number }) {
  const navigate = useNavigate();
  const { api, user, requestLogin } = useAuth();
  const { sessions, saveSession, dropSession } = useCheckoutSessions();
  const slot = useAsync(() => api.visaSlot(slotId), [api, slotId]);
  const detail = useAsync(() => api.showtime(slotId), [api, slotId]);
  const inventory = useAsync(() => api.visaInventory(slotId), [api, slotId]);
  const [selectedUnit, setSelectedUnit] = useState<number | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [holding, setHolding] = useState(false);
  const [accepting, setAccepting] = useState(false);

  const cancelled = detail.data?.status === 'CANCELLED';
  const sale = useProtectedSale({ api, showtimeId: slotId, user, requestLogin, saleClosed: cancelled });
  const started = slot.data ? Date.parse(slot.data.startsAt) <= sale.now.getTime() : false;
  const closed = cancelled || started;
  const admitted = sale.ui.kind === 'admitted';
  const offer = sale.ui.kind === 'exclusive_offer' ? sale.ui : null;
  const canReserve = !closed && (sale.protectedSale === false || admitted);
  const units = useMemo(() => inventory.data?.units ?? [], [inventory.data]);
  const availability = inventory.data ? countAvailability(units) : null;
  const chosen = units.find((unit) => unit.seatId === selectedUnit) ?? null;
  const offeredUnit = offer ? units.find((unit) => unit.seatId === offer.seatId) : undefined;
  const fee = slot.data?.fee.amount ?? chosen?.fee ?? 0;
  const facts = detail.data ? factsFromShowtime(detail.data) : slot.data ? factsFromSlot(slot.data, null) : null;
  const ownSession = Object.values(sessions).find((session) => session.hold.showtimeId === slotId && session.ownerUsername === user?.username);
  const discoveryPath = slot.data
    ? `/appointments?category=${slot.data.category.id}&consulate=${slot.data.consulate.id}&date=${slot.data.localStartsAt.slice(0, 10)}`
    : '/appointments';

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !holding && !accepting) inventory.reload();
    }, INVENTORY_REFRESH_MS);
    return () => clearInterval(timer);
  }, [inventory.reload, holding, accepting]);

  // Admission and offers change what is open to this applicant; refresh what they see right away.
  useEffect(() => {
    if (sale.ui.kind === 'admitted' || sale.ui.kind === 'exclusive_offer') inventory.reload();
  }, [sale.ui.kind, inventory.reload]);

  useEffect(() => {
    if (!canReserve) setSelectedUnit(null);
  }, [canReserve]);

  useEffect(() => {
    if (chosen && chosen.status !== 'AVAILABLE') setSelectedUnit(null);
  }, [chosen]);

  const ensureCustomer = async () => {
    const account = user ?? (await requestLogin());
    if (!account) return null;
    if (account.role !== 'CUSTOMER') {
      setNotice({ kind: 'error', title: 'Customer account required', text: 'Admin accounts cannot reserve appointments. Sign in with a customer account.' });
      return null;
    }
    return account;
  };

  const handleError = (error: unknown, username: string) => {
    if (error instanceof ApiError && error.code === 'ACTIVE_HOLD_EXISTS') {
      const holdId = typeof error.details?.holdId === 'string' ? error.details.holdId : null;
      if (holdId) {
        setNotice({ kind: 'existing-hold', holdId, resumable: sessions[holdId]?.ownerUsername === username });
      } else {
        setNotice({ kind: 'warning', title: 'You already hold this appointment time', text: 'Your earlier reservation hold is still active.' });
      }
      return;
    }
    const mapped = describeVisaHoldError(error);
    if (!mapped) return;
    if (mapped.inventoryChanged) {
      setSelectedUnit(null);
      inventory.reload();
    }
    setNotice({ kind: mapped.tone, title: mapped.title, text: mapped.text });
  };

  const reserve = async () => {
    if (!detail.data || !chosen) return;
    setNotice(null);
    let account = await ensureCustomer();
    if (!account) return;
    const admissionId = sale.ui.kind === 'admitted' ? sale.ui.admissionId : undefined;
    setHolding(true);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const sentAt = Date.now();
          const response = await api.createHold(slotId, [chosen.seatId], admissionId);
          saveSession({
            hold: response.data,
            showtime: detail.data,
            seats: [unitAsSeat(chosen)],
            skewMs: skewOf(response.serverDate, sentAt, Date.now()),
            ownerUsername: account.username,
          });
          navigate(`/checkout/${response.data.holdId}`);
          return;
        } catch (error) {
          if (error instanceof ApiError && error.status === 401 && attempt === 0) {
            account = await ensureCustomer();
            if (!account) return;
            continue;
          }
          handleError(error, account.username);
          sale.reload();
          return;
        }
      }
    } finally {
      setHolding(false);
    }
  };

  const acceptOffer = async () => {
    if (!detail.data || !offer) return;
    setNotice(null);
    let account = await ensureCustomer();
    if (!account) return;
    setAccepting(true);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const sentAt = Date.now();
          const response = await api.acceptOffer(slotId);
          const held = units.filter((unit) => response.data.seatIds.includes(unit.seatId)).map(unitAsSeat);
          saveSession({
            hold: response.data,
            showtime: detail.data,
            seats: held,
            skewMs: skewOf(response.serverDate, sentAt, Date.now()),
            ownerUsername: account.username,
          });
          navigate(`/checkout/${response.data.holdId}`);
          return;
        } catch (error) {
          if (error instanceof ApiError && error.status === 401 && attempt === 0) {
            account = await ensureCustomer();
            if (!account) return;
            continue;
          }
          handleError(error, account.username);
          sale.reload();
          return;
        }
      }
    } finally {
      setAccepting(false);
    }
  };

  const releaseExisting = async (holdId: string) => {
    setHolding(true);
    try {
      await api.releaseHold(holdId);
      dropSession(holdId);
      setNotice(null);
      sale.reload();
      inventory.reload();
    } catch (error) {
      setNotice({
        kind: 'error',
        title: 'Your earlier hold could not be released',
        text: error instanceof ApiError && error.code === 'PAYMENT_IN_PROGRESS'
          ? 'A payment for it is still being processed. Return to it to see the result.'
          : describeError(error),
      });
    } finally {
      setHolding(false);
    }
  };

  if (slot.status === 'error' && !slot.data) {
    if (slot.error instanceof ApiError && slot.error.status === 404) return <SlotMissing />;
    return (
      <div className="mx-auto max-w-3xl px-4 py-20">
        <StateMessage block tone="error" title="This appointment could not be loaded" testId="slot-error" action={<Button onClick={() => { slot.reload(); detail.reload(); inventory.reload(); }}>Try again</Button>}>
          {describeError(slot.error)}
        </StateMessage>
      </div>
    );
  }

  const adminViewer = user?.role === 'THEATER_ADMIN';

  return (
    <div className="mx-auto max-w-7xl px-4 pt-6 pb-20 sm:px-6">
      <Link to={discoveryPath} className="inline-flex items-center gap-1.5 rounded text-sm text-mist-400 hover:text-mist-50">
        <ArrowLeft className="size-4" aria-hidden /> All appointments
      </Link>

      <header className="mt-4 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          {slot.data ? (
            <>
              <p className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-[#0F1720] px-2.5 py-1 font-display text-xs font-semibold text-teal-300">{displayCode(slot.data.category.code)}</span>
                <span className="text-sm text-mist-400">{slot.data.consulate.name}</span>
              </p>
              <h1 data-testid="slot-title" className="mt-3 font-display text-3xl font-semibold tracking-tight text-mist-50 sm:text-4xl">
                {slotDate(slot.data.localStartsAt)} · {slotTimeRange(slot.data.localStartsAt, slot.data.localEndsAt, slot.data.timeZone)}
              </h1>
              <p className="mt-2 text-mist-400">{slot.data.category.name}</p>
            </>
          ) : (
            <div className="space-y-3"><div className="skeleton h-6 w-64" /><div className="skeleton h-10 w-96 max-w-full" /></div>
          )}
        </div>
        {slot.data && (
          <p className="text-sm text-mist-200">
            {price(slot.data.fee.amount)} <span className="text-mist-400">appointment fee</span> <SimulatedTag />
          </p>
        )}
      </header>

      <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-6">
          {sale.protectedSale === false ? (
            <StateMessage title="Open release" testId="open-release">
              This appointment time is not protected by a waiting room, so open interview slots can be reserved directly.
            </StateMessage>
          ) : (
            <VisaWaitingRoom
              ui={closed && sale.ui.kind !== 'loading' && sale.ui.kind !== 'error' ? { kind: 'sale_closed' } : sale.ui}
              now={sale.now}
              queue={sale.queue}
              timeZone={slot.data?.timeZone ?? 'Asia/Kolkata'}
              user={user}
              joining={sale.joining}
              error={sale.error}
              onJoin={() => void sale.join()}
              onRetry={sale.reload}
              onAcceptOffer={() => void acceptOffer()}
              acceptingOffer={accepting}
              offerUnitName={offeredUnit ? unitName(offeredUnit) : null}
              discoveryPath={discoveryPath}
              consumedAction={
                ownSession ? (
                  <ButtonLink to={`/checkout/${ownSession.hold.holdId}`} variant="onDark" data-testid="resume-checkout">
                    Continue to checkout <ArrowRight className="size-4" aria-hidden />
                  </ButtonLink>
                ) : (
                  <ButtonLink to="/tickets" variant="onDarkSecondary">My reservations</ButtonLink>
                )
              }
            />
          )}

          {canReserve && (
            <motion.section
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3 }}
              aria-labelledby="reserve-title"
              data-testid="reservation-panel"
              className="surface p-5 sm:p-7"
            >
              <p className="eyebrow text-mist-400">Appointment window</p>
              <h2 id="reserve-title" className="mt-2 font-display text-2xl font-semibold text-mist-50">Choose your interview slot</h2>
              <p className="mt-1 text-sm text-mist-400">
                {slot.data ? slotTimeRange(slot.data.localStartsAt, slot.data.localEndsAt, slot.data.timeZone) : ''} · One interview slot per admission. It is
                held for you while you complete the simulated checkout.
              </p>
              <div role="radiogroup" aria-labelledby="reserve-title" className="mt-5 grid gap-3 sm:grid-cols-2">
                {units.map((unit) => {
                  const open = unit.status === 'AVAILABLE';
                  const active = unit.seatId === selectedUnit;
                  return (
                    <label
                      key={unit.seatId}
                      data-testid="appointment-unit"
                      data-unit-id={unit.seatId}
                      data-status={unit.status}
                      className={`flex items-center justify-between gap-3 rounded-2xl border p-4 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-teal-400 ${
                        !open ? 'cursor-not-allowed border-ink-700 bg-ink-900 opacity-70' : active ? 'cursor-pointer border-teal-500 bg-teal-500/8 ring-1 ring-teal-500' : 'cursor-pointer border-ink-700 bg-ink-850 hover:border-ink-600'
                      }`}
                    >
                      <input
                        type="radio"
                        name="interview-slot"
                        className="sr-only"
                        checked={active}
                        disabled={!open || holding || adminViewer}
                        onChange={() => setSelectedUnit(unit.seatId)}
                      />
                      <span>
                        <span className="block font-semibold text-mist-50">{unitName(unit)}</span>
                        <span className={`block text-xs ${open ? 'text-teal-500' : 'text-mist-400'}`}>{unitStatusLabel(unit.status)}</span>
                      </span>
                      <span className="flex items-center gap-2 text-sm text-mist-200">
                        {price(unit.fee)}
                        {active && <CircleCheck className="size-5 text-teal-500" aria-hidden />}
                      </span>
                    </label>
                  );
                })}
                {units.length === 0 && <div className="skeleton h-20 sm:col-span-2" aria-label="Loading interview slots" />}
              </div>
              <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <p className="max-w-sm text-xs leading-relaxed text-mist-400">{VISA_PAYMENT_NOTICE}</p>
                <Button
                  size="lg"
                  onClick={() => void reserve()}
                  loading={holding}
                  disabled={!chosen || adminViewer}
                  data-testid="reserve-appointment"
                  icon={<ArrowRight className="size-4" aria-hidden />}
                >
                  {chosen ? `Reserve ${unitName(chosen)} · ${price(fee)}` : 'Choose an interview slot'}
                </Button>
              </div>
            </motion.section>
          )}

          {notice && <NoticePanel notice={notice} busy={holding} onResume={(holdId) => navigate(`/checkout/${holdId}`)} onRelease={(holdId) => void releaseExisting(holdId)} />}
          {adminViewer && (
            <StateMessage title="Admin accounts cannot reserve appointments" testId="admin-cannot-hold">
              Sign out and sign in with a demo customer account to join the waiting room.
            </StateMessage>
          )}
        </div>

        <aside className="min-w-0 space-y-4 lg:sticky lg:top-20 lg:self-start">
          <div className="surface p-5">
            <p className="eyebrow mb-4 text-mist-400">Appointment</p>
            {facts ? <AppointmentSummary facts={{ ...facts, address: detail.data?.theater.address ?? facts.address }} /> : <div className="skeleton h-32" />}
          </div>

          <div className="surface p-5" data-testid="slot-inventory">
            <div className="flex items-center justify-between gap-3">
              <p className="eyebrow text-mist-400">Live availability</p>
              <button type="button" onClick={inventory.reload} className="inline-flex items-center gap-1 rounded text-xs text-mist-400 hover:text-mist-50">
                <RefreshCw className={`size-3.5 ${inventory.status === 'loading' ? 'animate-spin' : ''}`} aria-hidden /> Refresh
              </button>
            </div>
            {availability ? (
              <>
                <p className="mt-3 font-display text-2xl font-semibold text-mist-50" data-testid="slot-availability-summary">{availabilityLabel(availability)}</p>
                <ul className="mt-4 space-y-2 text-sm">
                  {units.map((unit) => (
                    <li key={unit.seatId} className="flex items-center justify-between">
                      <span className="text-mist-200">{unitName(unit)}</span>
                      <span className={unit.status === 'AVAILABLE' ? 'font-medium text-teal-500' : 'text-mist-400'}>{unitStatusLabel(unit.status)}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-4 text-xs leading-relaxed text-mist-400">From the FairShot inventory, refreshed every few seconds. Slots held for the line are offered only to people waiting.</p>
              </>
            ) : inventory.status === 'error' ? (
              <p className="mt-3 text-sm text-mist-400">Availability could not be loaded. {describeError(inventory.error)}</p>
            ) : (
              <div className="skeleton mt-3 h-20" />
            )}
          </div>

          <VisaNotice disclaimer={slot.data?.disclaimer} />
        </aside>
      </div>
    </div>
  );
}

function NoticePanel({ notice, busy, onResume, onRelease }: { notice: Notice; busy: boolean; onResume: (holdId: string) => void; onRelease: (holdId: string) => void }) {
  if (notice.kind === 'existing-hold') {
    return (
      <StateMessage
        tone="warning"
        title="You already hold this appointment time"
        testId="reservation-error"
        action={
          <>
            {notice.resumable && <Button size="sm" onClick={() => onResume(notice.holdId)}>Resume checkout</Button>}
            <Button size="sm" variant="secondary" loading={busy} onClick={() => onRelease(notice.holdId)} data-testid="release-existing-hold">
              Release it
            </Button>
          </>
        }
      >
        Your earlier reservation hold for this time is still active. Resume it, or release it so the interview slot goes back to the line.
      </StateMessage>
    );
  }
  return (
    <StateMessage tone={notice.kind} title={notice.title} testId="reservation-error">
      {notice.text}
    </StateMessage>
  );
}
