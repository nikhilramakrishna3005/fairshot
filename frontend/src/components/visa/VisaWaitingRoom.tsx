import { useMemo, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, Check, CircleSlash, Clock3, LogIn, RefreshCw, Shuffle, Sparkles, TimerOff } from 'lucide-react';
import type { CurrentUser, QueueView } from '../../api/types.ts';
import type { QueueUiState } from '../../features/admission/queueUiState.ts';
import type { ConsumedOutcome } from '../../features/visa/consumed.ts';
import { formatMmSs, remainingSeconds } from '../../features/admission/countdown.ts';
import { JOURNEY_STEPS, isLateRegistration, journeyStep, remainingFraction } from '../../features/visa/journey.ts';
import { instantClock } from '../../features/visa/time.ts';
import { Button, ButtonLink } from '../ui/Button.tsx';
import { CountdownRing } from './CountdownRing.tsx';

export interface VisaWaitingRoomProps {
  ui: QueueUiState;
  now: Date;
  queue: QueueView | null;
  timeZone: string;
  user: CurrentUser | null;
  joining: boolean;
  error: string | null;
  onJoin: () => void;
  onRetry: () => void;
  onAcceptOffer: () => void;
  acceptingOffer: boolean;
  /** "Interview slot 2" for a live offer, when the offered unit is known. */
  offerUnitName: string | null;
  /** What became of the hold once the admission or offer was used. */
  consumed: ConsumedOutcome;
  discoveryPath: string;
}

function Timer({ label, expiresAt, now, testId }: { label: string; expiresAt: string; now: Date; testId: string }) {
  const display = formatMmSs(remainingSeconds(expiresAt, now));
  return (
    <>
      <span className="text-[0.7rem] font-semibold tracking-[0.18em] text-slate-300 uppercase">{label}</span>
      {/* Not a live region: the state title announces changes, the ticking digits stay quiet. */}
      <span role="timer" aria-label={`${label} ${display}`} data-testid={testId} className="mt-1 font-display text-5xl font-semibold tabular-nums text-white sm:text-6xl">
        {display}
      </span>
    </>
  );
}

function RingLabel({ icon, title, sub }: { icon?: ReactNode; title: string; sub?: string }) {
  return (
    <>
      {icon}
      <span className="mt-2 font-display text-2xl font-semibold text-white">{title}</span>
      {sub && <span className="mt-1 text-xs text-slate-300">{sub}</span>}
    </>
  );
}

/** Measured when an expiry first appears, because the payloads carry the deadline but not the TTL. */
function useInitialSpan(expiresAt: string | null, now: Date): number {
  return useMemo(() => (expiresAt ? Math.max(1_000, Date.parse(expiresAt) - now.getTime()) : 1), [expiresAt]);
}

function JourneyRail({ ui, complete }: { ui: QueueUiState; complete: boolean }) {
  const current = journeyStep(ui);
  const currentIndex = current ? JOURNEY_STEPS.findIndex((step) => step.id === current) : -1;
  return (
    <ol className="grid grid-cols-4 gap-2" aria-label="Your progress">
      {JOURNEY_STEPS.map((step, index) => {
        const done = complete || (currentIndex >= 0 && index < currentIndex);
        const active = !complete && index === currentIndex;
        return (
          <li key={step.id} className="min-w-0" aria-current={active ? 'step' : undefined}>
            <span className={`block h-1 rounded-full transition-colors duration-500 ${done ? 'bg-teal-300' : active ? 'bg-gradient-to-r from-teal-300 to-teal-300/30' : 'bg-white/10'}`} />
            <span className={`mt-2 hidden text-xs sm:block ${active ? 'font-semibold text-white' : done ? 'text-slate-300' : 'text-slate-400'}`}>
              {step.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function PositionLines({ rank, position, band }: { rank: number | null; position: number | null; band: 'OPENING' | 'LATE' }) {
  if (rank === null && position === null) return null;
  return (
    <dl className="mt-5 grid max-w-sm grid-cols-2 gap-3">
      {position !== null && (
        <div className="rounded-2xl bg-white/5 px-4 py-3 ring-1 ring-white/10">
          <dt className="text-xs text-slate-300">Position in line</dt>
          <dd data-testid="queue-position" className="mt-1 font-display text-2xl font-semibold text-white tabular-nums">{position}</dd>
        </div>
      )}
      {rank !== null && (
        <div className="rounded-2xl bg-white/5 px-4 py-3 ring-1 ring-white/10">
          {/* Late joiners were not part of the draw; their rank is their arrival order. */}
          <dt className="text-xs text-slate-300">{band === 'OPENING' ? 'Draw rank' : 'Arrival rank'}</dt>
          <dd data-testid="queue-rank" className="mt-1 font-display text-2xl font-semibold text-white tabular-nums">{rank}</dd>
        </div>
      )}
    </dl>
  );
}

const OPENING_RULE =
  'Everyone who joins before the registration window closes has the same chance: the order is drawn at random ' +
  'when it closes, so joining first gives no advantage.';
const LATE_RULE =
  'The registration window has closed and the draw is done. New joiners line up after the drawn line, in arrival order.';
const RELEASE_RULE =
  'If a reserved interview slot is released, it is offered exclusively to the next person in line — never to ' +
  'whoever refreshes fastest.';

export function VisaWaitingRoom(props: VisaWaitingRoomProps) {
  const { ui, now, queue, timeZone, user, joining, error, onJoin, onRetry, onAcceptOffer, acceptingOffer, offerUnitName, consumed, discoveryPath } = props;
  const late = queue ? isLateRegistration(queue, now) : false;
  const activeHold = ui.kind === 'entitlement_consumed' && consumed.kind === 'active' ? consumed : null;
  const deadline = ui.kind === 'admitted' || ui.kind === 'exclusive_offer' ? ui.expiresAt : activeHold?.expiresAt ?? null;
  const span = useInitialSpan(deadline, now);
  const deadlineFraction = deadline ? Math.max(0, Date.parse(deadline) - now.getTime()) / span : null;
  const customer = user?.role === 'CUSTOMER';

  let title: string;
  let body: ReactNode;
  let ring: ReactNode;
  let ringFraction: number | null = null;
  let ringTone: 'teal' | 'amber' | 'muted' = 'teal';
  let actions: ReactNode = null;
  let rule: string | null = late ? LATE_RULE : OPENING_RULE;

  const joinButton = (
    <Button
      size="lg"
      onClick={onJoin}
      loading={joining}
      disabled={user?.role === 'THEATER_ADMIN'}
      data-testid="join-queue"
      icon={user ? undefined : <LogIn className="size-4" aria-hidden />}
      variant="onDark"
    >
      {!user ? 'Sign in to join' : late ? 'Join the line' : 'Join the waiting room'}
    </Button>
  );

  switch (ui.kind) {
    case 'loading':
    case 'unprotected':
      title = 'Connecting to the waiting room';
      body = <p>Checking this release’s registration window and your place.</p>;
      ring = <RingLabel title="Connecting" />;
      rule = null;
      break;
    case 'error':
      title = 'Waiting room unavailable';
      body = <p role="alert">{ui.message}</p>;
      ring = <RingLabel icon={<CircleSlash className="size-8 text-slate-300" aria-hidden />} title="Offline" />;
      ringTone = 'muted';
      ringFraction = 0;
      actions = (
        <Button variant="onDark" onClick={onRetry} data-testid="waiting-room-retry" icon={<RefreshCw className="size-4" aria-hidden />}>
          Try again
        </Button>
      );
      rule = null;
      break;
    case 'registration_not_open':
      title = 'Registration opens soon';
      body = (
        <p>
          Registration opens at <span className="font-medium text-white">{instantClock(ui.opensAt, timeZone)}</span>. Keep this page open — the join button
          activates on its own. Arriving early gives no advantage.
        </p>
      );
      ring = <Timer label="Opens in" expiresAt={ui.opensAt} now={now} testId="registration-opens-countdown" />;
      ringTone = 'muted';
      break;
    case 'registration_open':
      title = late ? 'Late registration is open' : 'Registration is open';
      body = late ? (
        <p>The randomized draw for this release has already run. You can still join; admissions continue while interview slots remain.</p>
      ) : (
        <p>
          Join any time before <span className="font-medium text-white">{instantClock(ui.windowClosesAt, timeZone)}</span>. When the window closes,
          everyone who joined is placed in a random order.
        </p>
      );
      if (late) {
        ring = <RingLabel icon={<Clock3 className="size-8 text-teal-300" aria-hidden />} title="Arrival order" sub="after the drawn line" />;
        ringFraction = 1;
        ringTone = 'muted';
      } else {
        ring = <Timer label="Window closes in" expiresAt={ui.windowClosesAt} now={now} testId="registration-closes-countdown" />;
        ringFraction = remainingFraction(ui.opensAt, ui.windowClosesAt, now);
      }
      actions = (
        <div className="flex flex-col items-start gap-3">
          {joinButton}
          {!user && (
            <p data-testid="sign-in-required" className="text-xs text-slate-300">
              Sign in with a local demo customer account. Your place is tied to that account; no personal details are collected.
            </p>
          )}
          {user?.role === 'THEATER_ADMIN' && <p className="text-xs text-amber-300">Admin accounts cannot join. Sign in as a customer.</p>}
        </div>
      );
      break;
    case 'waiting_for_draw': {
      const drawPending = ui.band === 'OPENING' && queue !== null && !late;
      title = drawPending ? 'You’re in. The draw is pending' : 'You’re in the waiting room';
      body = drawPending ? (
        <p>Your entry is recorded. When the registration window closes, every entry gets a random rank at the same moment.</p>
      ) : (
        <p>Your entry is recorded. Your position appears as soon as the server assigns it.</p>
      );
      ring = drawPending ? (
        <Timer label="Draw in" expiresAt={queue!.windowClosesAt} now={now} testId="draw-countdown" />
      ) : (
        <RingLabel icon={<Shuffle className="size-8 text-teal-300" aria-hidden />} title="Placing you" />
      );
      ringFraction = drawPending ? remainingFraction(queue!.opensAt, queue!.windowClosesAt, now) : null;
      break;
    }
    case 'queue_position_assigned':
      title = 'Your place in line';
      body = (
        <>
          <p>{ui.band === 'OPENING' ? 'The draw is complete.' : 'You joined after the draw, so you are placed in arrival order.'} Admission advances automatically — stay on this page.</p>
          <PositionLines rank={ui.rank} position={ui.position} band={ui.band} />
        </>
      );
      ring = ui.position !== null
        ? <RingLabel title={`#${ui.position}`} sub="in line" />
        : <RingLabel title="Ranked" sub="waiting for admission" />;
      break;
    case 'waiting_for_admission':
      title = ui.position === 1 ? 'You’re next' : 'Waiting for admission';
      body = (
        <>
          <p>{ui.position === 1 ? 'You are at the front of the line. Admission is issued as soon as an interview slot can be offered.' : 'Admission is issued automatically. Keep this page open.'}</p>
          <PositionLines rank={ui.rank} position={ui.position} band={ui.band} />
        </>
      );
      ring = <RingLabel icon={<Sparkles className="size-8 text-teal-300" aria-hidden />} title={ui.position === 1 ? 'Next' : 'Waiting'} />;
      break;
    case 'admitted':
      title = 'You’re admitted';
      body = <p>Your admission is exclusive to you. Choose one interview slot below before the timer ends.</p>;
      ring = <Timer label="Admission ends in" expiresAt={ui.expiresAt} now={now} testId="admission-countdown" />;
      ringFraction = deadlineFraction;
      rule = null;
      break;
    case 'exclusive_offer':
      title = 'Exclusive appointment offer';
      body = (
        <p>
          {offerUnitName ? <span className="font-medium text-white">{offerUnitName}</span> : 'A released interview slot'} is reserved for you alone. Accept it to
          continue to the simulated checkout.
        </p>
      );
      ring = <Timer label="Offer ends in" expiresAt={ui.expiresAt} now={now} testId="offer-countdown" />;
      ringFraction = deadlineFraction;
      ringTone = 'amber';
      actions = (
        <Button size="lg" onClick={onAcceptOffer} loading={acceptingOffer} disabled={!customer} data-testid="accept-offer" variant="offer">
          Accept exclusive offer
        </Button>
      );
      rule = RELEASE_RULE;
      break;
    case 'offer_or_admission_expired':
      title = 'Your turn expired';
      body = <p>The admission or offer window closed before a reservation was made. FairShot does not re-enter the same release after a turn expires, so the next person in line goes ahead.</p>;
      ring = <RingLabel icon={<TimerOff className="size-8 text-slate-300" aria-hidden />} title="Expired" />;
      ringTone = 'muted';
      ringFraction = 0;
      actions = <ButtonLink to={discoveryPath} variant="onDark">Find another appointment</ButtonLink>;
      rule = null;
      break;
    case 'entitlement_consumed':
      rule = null;
      switch (consumed.kind) {
        case 'active':
          title = 'Finish your checkout';
          body = <p>Your admission reserved an interview slot for you alone. Complete the simulated checkout before the hold ends; if it runs out, the slot goes back to the line and no payment is taken.</p>;
          ring = <Timer label="Hold ends in" expiresAt={consumed.expiresAt} now={now} testId="consumed-hold-countdown" />;
          ringFraction = deadlineFraction;
          actions = (
            <ButtonLink to={`/checkout/${consumed.holdId}`} variant="onDark" data-testid="resume-checkout">
              Continue to checkout <ArrowRight className="size-4" aria-hidden />
            </ButtonLink>
          );
          break;
        case 'confirmed':
          title = 'Appointment confirmed';
          body = <p>Your admission was used for this appointment, and the simulated payment confirmed it.</p>;
          ring = <RingLabel icon={<Check className="size-9 text-teal-300" aria-hidden />} title="Confirmed" />;
          ringFraction = 1;
          actions = (
            <ButtonLink to={consumed.bookingId ? `/bookings/${consumed.bookingId}` : '/tickets'} variant="onDark" data-testid="view-appointment">
              View appointment
            </ButtonLink>
          );
          break;
        case 'released':
        case 'expired':
          title = consumed.kind === 'released' ? 'Hold released' : 'Hold expired';
          body = (
            <p>
              {consumed.kind === 'released' ? 'You released the interview slot before paying' : 'The hold ran out before payment'}, so it
              went back to the line for the next applicant. No payment was taken. Each applicant has one turn per release, so this
              admission cannot be used again.
            </p>
          );
          ring = <RingLabel icon={<TimerOff className="size-8 text-slate-300" aria-hidden />} title={consumed.kind === 'released' ? 'Released' : 'Expired'} />;
          ringTone = 'muted';
          ringFraction = 0;
          actions = <ButtonLink to={discoveryPath} variant="onDark">Find another appointment</ButtonLink>;
          break;
        case 'checking':
          title = 'Admission used';
          body = <p>Checking the status of your reservation…</p>;
          ring = <RingLabel icon={<Check className="size-9 text-teal-300" aria-hidden />} title="Used" />;
          ringTone = 'muted';
          ringFraction = 1;
          break;
        case 'unknown':
          title = 'Admission used';
          body = <p>Your admission was used for a reservation hold, and each applicant has one turn per release. A confirmed appointment appears under My reservations.</p>;
          ring = <RingLabel icon={<Check className="size-9 text-teal-300" aria-hidden />} title="Used" />;
          ringTone = 'muted';
          ringFraction = 1;
          actions = <ButtonLink to="/tickets" variant="onDarkSecondary">My reservations</ButtonLink>;
          break;
      }
      break;
    case 'sale_closed':
      title = 'This release is closed';
      body = <p>It no longer accepts new entries or admissions.</p>;
      ring = <RingLabel icon={<CircleSlash className="size-8 text-slate-300" aria-hidden />} title="Closed" />;
      ringTone = 'muted';
      ringFraction = 0;
      actions = <ButtonLink to={discoveryPath} variant="onDark">Find another appointment</ButtonLink>;
      rule = null;
      break;
  }

  return (
    <section
      data-testid="waiting-room"
      data-state={ui.kind}
      data-outcome={ui.kind === 'entitlement_consumed' ? consumed.kind : undefined}
      aria-labelledby="waiting-room-title"
      className="relative isolate overflow-hidden rounded-[2rem] bg-[#0F1720] p-6 text-slate-300 shadow-2xl ring-1 ring-white/5 sm:p-10"
    >
      <div className="pointer-events-none absolute inset-0 -z-10" aria-hidden>
        <div className={`absolute -top-32 -right-24 size-[28rem] rounded-full blur-3xl transition-colors duration-700 ${ringTone === 'amber' ? 'bg-amber-400/15' : 'bg-teal-400/15'}`} />
        <div className="absolute -bottom-40 -left-24 size-[24rem] rounded-full bg-teal-700/20 blur-3xl" />
        <div className="absolute inset-0 bg-[linear-gradient(rgb(255_255_255/0.035)_1px,transparent_1px),linear-gradient(90deg,rgb(255_255_255/0.035)_1px,transparent_1px)] [background-size:44px_44px] [mask-image:radial-gradient(ellipse_at_center,black,transparent_75%)]" />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[0.7rem] font-semibold tracking-[0.2em] text-teal-300 uppercase">Protected release · Waiting room</p>
        <p className="text-xs text-slate-400">Updates automatically</p>
      </div>
      <div className="mt-5">
        <JourneyRail ui={ui} complete={ui.kind === 'entitlement_consumed' && consumed.kind === 'confirmed'} />
      </div>

      <div className="mt-8 grid items-center gap-8 md:grid-cols-[auto_1fr] md:gap-12">
        <div className="mx-auto">
          <CountdownRing fraction={ringFraction} tone={ringTone}>
            {ring}
          </CountdownRing>
        </div>
        <div className="min-w-0">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={ui.kind} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.25 }}>
              <h2 id="waiting-room-title" className="font-display text-3xl leading-tight font-semibold tracking-tight text-white sm:text-4xl">
                {title}
              </h2>
              <div className="mt-3 max-w-xl text-sm leading-relaxed text-slate-300 sm:text-base">{body}</div>
              {actions && <div className="mt-6">{actions}</div>}
            </motion.div>
          </AnimatePresence>
          {/* State changes are announced here; countdown digits are not. */}
          <p className="sr-only" aria-live="polite" data-testid="waiting-room-announcer">{title}</p>
          {error && ui.kind !== 'error' && (
            <p role="alert" className="mt-4 rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-200 ring-1 ring-red-400/30">
              {error}
            </p>
          )}
          {rule && <p data-testid="fairness-copy" className="mt-6 max-w-xl border-t border-white/10 pt-4 text-xs leading-relaxed text-slate-400">{rule}</p>}
        </div>
      </div>
    </section>
  );
}
