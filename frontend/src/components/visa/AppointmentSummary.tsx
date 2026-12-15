import { Building2, CalendarDays, Clock3, FileBadge } from 'lucide-react';
import type { AppointmentFacts } from '../../features/visa/labels.ts';
import { zoneLabel } from '../../features/visa/time.ts';
import { localTime, longDate } from '../../lib/dates.ts';

export function appointmentTime(facts: AppointmentFacts): string {
  const range = facts.endTime ? `${localTime(facts.startTime)} – ${localTime(facts.endTime)}` : localTime(facts.startTime);
  return `${range} ${zoneLabel(facts.timeZone)}`;
}

/** Category, consulate and IST time of an appointment, without posters or cinema terms. */
export function AppointmentSummary({ facts, compact }: { facts: AppointmentFacts; compact?: boolean }) {
  const row = 'flex items-start gap-3';
  return (
    <dl className={`space-y-3 text-sm ${compact ? '' : 'sm:space-y-4'}`} data-testid="appointment-summary">
      <div className={row}>
        <FileBadge className="mt-0.5 size-4 shrink-0 text-teal-500" aria-hidden />
        <div>
          <dt className="sr-only">Visa category</dt>
          <dd className={`font-display font-semibold text-mist-50 ${compact ? 'text-base' : 'text-lg'}`} data-testid="appointment-category">{facts.category}</dd>
        </div>
      </div>
      <div className={row}>
        <Building2 className="mt-0.5 size-4 shrink-0 text-teal-500" aria-hidden />
        <div className="min-w-0">
          <dt className="sr-only">Consular location</dt>
          <dd className="text-mist-200" data-testid="appointment-consulate">
            {facts.consulate}
            {facts.address && !compact && <span className="block text-xs text-mist-400">{facts.address}</span>}
          </dd>
        </div>
      </div>
      <div className={row}>
        <CalendarDays className="mt-0.5 size-4 shrink-0 text-teal-500" aria-hidden />
        <div>
          <dt className="sr-only">Date</dt>
          <dd className="text-mist-200" data-testid="appointment-date">{longDate(facts.date)}</dd>
        </div>
      </div>
      <div className={row}>
        <Clock3 className="mt-0.5 size-4 shrink-0 text-teal-500" aria-hidden />
        <div>
          <dt className="sr-only">Appointment window</dt>
          <dd className="text-mist-200" data-testid="appointment-time">{appointmentTime(facts)}</dd>
        </div>
      </div>
    </dl>
  );
}
