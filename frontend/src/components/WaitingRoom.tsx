import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Clock3, ShieldCheck, Ticket, Users } from 'lucide-react';
import type { QueueUiState } from '../features/admission/queueUiState.ts';
import { formatMmSs, remainingSeconds } from '../features/admission/countdown.ts';
import { localTime, longDate } from '../lib/dates.ts';
import { Button } from './ui/Button.tsx';

export interface WaitingRoomProps {
  ui: QueueUiState;
  now: Date;
  joining?: boolean;
  error?: string | null;
  onJoin?: () => void;
  onAcceptOffer?: () => void;
  acceptingOffer?: boolean;
  onRetry?: () => void;
}

function opensLabel(opensAt: string): string {
  const date = opensAt.slice(0, 10);
  const time = opensAt.slice(11, 19);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}:\d{2}$/.test(time)) {
    return new Date(opensAt).toLocaleString();
  }
  return `${longDate(date)} · ${localTime(time)} UTC`;
}

function RankLines({ rank, position }: { rank: number | null; position: number | null }) {
  return (
    <ul className="mt-3 space-y-1 text-sm text-mist-300">
      {rank !== null && (
        <li data-testid="queue-rank">
          Draw rank <span className="font-semibold text-mist-50">{rank}</span>
        </li>
      )}
      {position !== null && (
        <li data-testid="queue-position">
          Position in line <span className="font-semibold text-mist-50">{position}</span>
        </li>
      )}
    </ul>
  );
}

function FairnessNote() {
  return (
    <p data-testid="fairness-copy" className="mt-3 text-xs leading-relaxed text-mist-500">
      Opening-window joins are admitted in a randomized order. Seats released after a hold expires go to the next
      eligible person in line — not whoever refreshes first.
    </p>
  );
}

function Panel({
  kind,
  title,
  children,
  icon,
}: {
  kind: QueueUiState['kind'];
  title: string;
  children: ReactNode;
  icon: ReactNode;
}) {
  return (
    <motion.div
      key={kind}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.22 }}
      data-testid="waiting-room"
      data-state={kind}
      className="surface p-5"
    >
      <p className="eyebrow flex items-center gap-2">
        {icon}
        Fair sale
      </p>
      {/* Announce state changes, not the ticking countdown (HoldCountdown pattern). */}
      <h2 className="mt-2 font-display text-xl font-semibold text-mist-50" aria-live="polite">
        {title}
      </h2>
      {children}
    </motion.div>
  );
}

function Countdown({ testId, label, expiresAt, now }: { testId: string; label: string; expiresAt: string; now: Date }) {
  const left = remainingSeconds(expiresAt, now);
  const display = formatMmSs(left);
  return (
    <p
      data-testid={testId}
      className="mt-3 font-display text-3xl font-semibold tabular-nums text-mist-50"
      aria-label={`${label} ${display}`}
    >
      {display}
    </p>
  );
}

export function WaitingRoom({
  ui,
  now,
  joining = false,
  error = null,
  onJoin,
  onAcceptOffer,
  acceptingOffer = false,
  onRetry,
}: WaitingRoomProps) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      {ui.kind === 'loading' && (
        <Panel kind="loading" title="Checking Fair sale status" icon={<ShieldCheck className="size-3.5 text-teal-500" aria-hidden />}>
          <p className="mt-2 text-sm text-mist-400">Looking up the waiting room for this showtime…</p>
        </Panel>
      )}

      {ui.kind === 'error' && (
        <Panel kind="error" title="Waiting room unavailable" icon={<ShieldCheck className="size-3.5 text-danger-400" aria-hidden />}>
          <p className="mt-2 text-sm text-mist-400" role="alert">
            {ui.message}
          </p>
          {onRetry && (
            <Button size="sm" className="mt-4" onClick={onRetry} data-testid="waiting-room-retry">
              Try again
            </Button>
          )}
        </Panel>
      )}

      {ui.kind === 'unprotected' && null}

      {ui.kind === 'registration_not_open' && (
        <Panel kind="registration_not_open" title="Registration opens soon" icon={<Clock3 className="size-3.5 text-teal-500" aria-hidden />}>
          <p className="mt-2 text-sm text-mist-400">
            Join the waiting room when registration opens at <span className="text-mist-200">{opensLabel(ui.opensAt)}</span>.
          </p>
          <FairnessNote />
          {error && (
            <p className="mt-3 text-sm text-danger-400" role="alert">
              {error}
            </p>
          )}
        </Panel>
      )}

      {ui.kind === 'registration_open' && (
        <Panel kind="registration_open" title="Registration is open" icon={<Users className="size-3.5 text-teal-500" aria-hidden />}>
          <p className="mt-2 text-sm text-mist-400">
            Join now to enter the opening-window draw. Window closes at{' '}
            <span className="text-mist-200">{opensLabel(ui.windowClosesAt)}</span>.
          </p>
          <FairnessNote />
          {error && (
            <p className="mt-3 text-sm text-danger-400" role="alert">
              {error}
            </p>
          )}
          {onJoin && (
            <Button size="sm" className="mt-4" loading={joining} onClick={onJoin} data-testid="join-queue">
              Join queue
            </Button>
          )}
        </Panel>
      )}

      {ui.kind === 'waiting_for_draw' && (
        <Panel kind="waiting_for_draw" title="You are in the waiting room" icon={<Users className="size-3.5 text-teal-500" aria-hidden />}>
          <p className="mt-2 text-sm text-mist-400">
            Joined for the {ui.band === 'OPENING' ? 'opening' : 'late'} band. The draw has not assigned ranks yet.
          </p>
          <FairnessNote />
        </Panel>
      )}

      {ui.kind === 'queue_position_assigned' && (
        <Panel kind="queue_position_assigned" title="Your place in line" icon={<Users className="size-3.5 text-teal-500" aria-hidden />}>
          <p className="mt-2 text-sm text-mist-400">
            The draw is complete for the {ui.band === 'OPENING' ? 'opening' : 'late'} band. Stay on this page — admission
            advances automatically.
          </p>
          <RankLines rank={ui.rank} position={ui.position} />
          <FairnessNote />
        </Panel>
      )}

      {ui.kind === 'waiting_for_admission' && (
        <Panel kind="waiting_for_admission" title="Almost your turn" icon={<Ticket className="size-3.5 text-teal-500" aria-hidden />}>
          <p className="mt-2 text-sm text-mist-400">
            You are next in line for admission. Keep this page open.
          </p>
          <RankLines rank={ui.rank} position={ui.position} />
          <FairnessNote />
        </Panel>
      )}

      {ui.kind === 'admitted' && (
        <Panel kind="admitted" title="You are admitted — pick a seat" icon={<Ticket className="size-3.5 text-teal-500" aria-hidden />}>
          <p className="mt-2 text-sm text-mist-400">Choose one available seat before your admission expires.</p>
          <Countdown testId="admission-countdown" label="Admission expires in" expiresAt={ui.expiresAt} now={now} />
          <FairnessNote />
        </Panel>
      )}

      {ui.kind === 'exclusive_offer' && (
        <Panel kind="exclusive_offer" title="Exclusive seat offer" icon={<Ticket className="size-3.5 text-teal-500" aria-hidden />}>
          <p className="mt-2 text-sm text-mist-400">
            A released seat is reserved for you alone. Accept before the offer expires.
          </p>
          <Countdown testId="offer-countdown" label="Offer expires in" expiresAt={ui.expiresAt} now={now} />
          {error && (
            <p className="mt-3 text-sm text-danger-400" role="alert">
              {error}
            </p>
          )}
          {onAcceptOffer && (
            <Button
              size="sm"
              className="mt-4"
              loading={acceptingOffer}
              onClick={onAcceptOffer}
              data-testid="accept-offer"
            >
              Accept exclusive offer
            </Button>
          )}
        </Panel>
      )}

      {ui.kind === 'offer_or_admission_expired' && (
        <Panel kind="offer_or_admission_expired" title="Your turn expired" icon={<Clock3 className="size-3.5 text-warning-400" aria-hidden />}>
          <p className="mt-2 text-sm text-mist-400">
            The admission or offer window closed without a hold. Rejoin if registration is still open.
          </p>
          {onJoin && (
            <Button size="sm" className="mt-4" loading={joining} onClick={onJoin} data-testid="join-queue">
              Join queue
            </Button>
          )}
        </Panel>
      )}

      {ui.kind === 'entitlement_consumed' && (
        <Panel kind="entitlement_consumed" title="Seat already held" icon={<ShieldCheck className="size-3.5 text-success-400" aria-hidden />}>
          <p className="mt-2 text-sm text-mist-400">Your Fair sale entitlement was used. Continue to checkout if you have an active hold.</p>
        </Panel>
      )}

      {ui.kind === 'sale_closed' && (
        <Panel kind="sale_closed" title="Sale closed" icon={<ShieldCheck className="size-3.5 text-mist-500" aria-hidden />}>
          <p className="mt-2 text-sm text-mist-400">This Fair sale is no longer accepting queue entries or admissions.</p>
        </Panel>
      )}
    </AnimatePresence>
  );
}
