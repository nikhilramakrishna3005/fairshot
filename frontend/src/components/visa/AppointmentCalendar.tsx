import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { DaySummary } from '../../features/visa/availability.ts';
import { WEEKDAY_HEADERS, monthGrid, monthOf, monthTitle, moveDate, shiftMonth } from '../../features/visa/calendar.ts';
import { longDate } from '../../lib/dates.ts';

export interface AppointmentCalendarProps {
  month: string;
  onMonthChange: (month: string) => void;
  today: string;
  selected: string | null;
  onSelect: (date: string) => void;
  /** Only dates the API was asked about have an entry; missing means still loading or not queried. */
  summary: Readonly<Record<string, DaySummary>>;
  loading: boolean;
}

function describeDay(summary: DaySummary | undefined, past: boolean, loading: boolean): string {
  if (past) return 'past';
  if (!summary) return loading ? 'checking' : 'not checked';
  if (summary.slots === 0) return 'no appointments';
  const times = `${summary.slots} ${summary.slots === 1 ? 'time' : 'times'}`;
  if (!summary.availability) return times;
  return summary.availability.available === 0 ? `${times}, fully reserved` : `${times}, ${summary.availability.available} open`;
}

function anchorDate(month: string, selected: string | null, today: string): string {
  if (selected && monthOf(selected) === month) return selected;
  if (monthOf(today) === month) return today;
  return `${month}-01`;
}

/** A month grid following the WAI-ARIA date-grid pattern: one tab stop, arrow keys move, Enter selects. */
export function AppointmentCalendar({ month, onMonthChange, today, selected, onSelect, summary, loading }: AppointmentCalendarProps) {
  const weeks = monthGrid(month);
  const minMonth = monthOf(today);
  const [focusDate, setFocusDate] = useState(() => anchorDate(month, selected, today));
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocus = useRef(false);

  if (monthOf(focusDate) !== month) {
    // The month changed through the header buttons: move the single tab stop into it.
    setFocusDate(anchorDate(month, selected, today));
  }

  useEffect(() => {
    if (!pendingFocus.current) return;
    pendingFocus.current = false;
    buttons.current.get(focusDate)?.focus();
  }, [focusDate, month]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, date: string) => {
    const next = moveDate(date, event.key);
    if (!next) return;
    event.preventDefault();
    if (monthOf(next) < minMonth) return;
    pendingFocus.current = true;
    if (monthOf(next) !== month) onMonthChange(monthOf(next));
    setFocusDate(next);
  };

  const titleId = `calendar-title-${month}`;
  return (
    <div data-testid="calendar">
      <div className="flex items-center justify-between gap-3">
        <h3 id={titleId} className="font-display text-lg font-semibold text-mist-50" aria-live="polite">
          {monthTitle(month)}
        </h3>
        <div className="flex gap-1">
          <button
            type="button"
            onClick={() => onMonthChange(shiftMonth(month, -1))}
            disabled={month <= minMonth}
            className="grid size-9 place-items-center rounded-xl text-mist-200 hover:bg-ink-800 disabled:opacity-35"
            aria-label="Previous month"
            data-testid="calendar-previous"
          >
            <ChevronLeft className="size-4" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => onMonthChange(shiftMonth(month, 1))}
            className="grid size-9 place-items-center rounded-xl text-mist-200 hover:bg-ink-800"
            aria-label="Next month"
            data-testid="calendar-next"
          >
            <ChevronRight className="size-4" aria-hidden />
          </button>
        </div>
      </div>

      <table role="grid" aria-labelledby={titleId} className="mt-4 w-full table-fixed border-separate border-spacing-1">
        <thead>
          <tr>
            {WEEKDAY_HEADERS.map((day) => (
              <th key={day} scope="col" className="pb-1 text-center text-[0.7rem] font-semibold tracking-wide text-mist-400 uppercase">
                {day}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week, row) => (
            <tr key={row}>
              {week.map((date, column) => {
                if (!date) return <td key={column} role="gridcell" aria-hidden />;
                const past = date < today;
                const day = summary[date];
                const bookable = !past && (day?.slots ?? 0) > 0;
                const open = day?.availability?.available ?? null;
                const isSelected = date === selected;
                return (
                  <td key={date} role="gridcell" aria-selected={isSelected}>
                    <button
                      ref={(element) => {
                        if (element) buttons.current.set(date, element);
                        else buttons.current.delete(date);
                      }}
                      type="button"
                      tabIndex={date === focusDate ? 0 : -1}
                      aria-disabled={!bookable}
                      aria-label={`${longDate(date)}, ${describeDay(day, past, loading)}`}
                      aria-current={date === today ? 'date' : undefined}
                      data-testid={`calendar-day-${date}`}
                      data-has-slots={bookable}
                      onClick={() => {
                        setFocusDate(date);
                        if (bookable) onSelect(date);
                      }}
                      onKeyDown={(event) => onKeyDown(event, date)}
                      className={`relative flex h-14 w-full flex-col items-center justify-center rounded-xl text-sm transition-colors sm:h-16 ${
                        isSelected
                          ? 'bg-[#0F1720] text-white shadow-lg'
                          : bookable
                            ? 'bg-ink-850 text-mist-50 ring-1 ring-ink-700 hover:ring-teal-400'
                            : 'cursor-default text-mist-400'
                      }`}
                    >
                      <span className={`font-semibold tabular-nums ${date === today && !isSelected ? 'text-teal-500' : ''}`}>{Number(date.slice(8, 10))}</span>
                      {bookable ? (
                        <span
                          className={`mt-1 h-1.5 w-1.5 rounded-full ${open === null ? 'bg-ink-600' : open > 0 ? (isSelected ? 'bg-teal-300' : 'bg-teal-500') : 'bg-amber-500'}`}
                          aria-hidden
                        />
                      ) : !past && !day && loading ? (
                        <span className="mt-1 h-1.5 w-4 animate-pulse rounded-full bg-ink-700" aria-hidden />
                      ) : null}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>

      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-mist-400" aria-label="Legend">
        <li className="flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-teal-500" aria-hidden />Open capacity</li>
        <li className="flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-amber-500" aria-hidden />Fully reserved</li>
        <li className="flex items-center gap-1.5"><span className="size-1.5 rounded-full bg-ink-600" aria-hidden />Checking availability</li>
      </ul>
    </div>
  );
}
