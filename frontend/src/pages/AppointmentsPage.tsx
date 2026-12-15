import { useEffect, useMemo } from 'react';
import { ArrowRight, Building2, CalendarSearch, GraduationCap, Briefcase, Plane, RefreshCw, ShieldCheck } from 'lucide-react';
import { motion } from 'motion/react';
import { useSearchParams } from 'react-router';
import type { VisaCategory, VisaConsulate, VisaInventory, VisaSlot } from '../api/types.ts';
import { useAuth } from '../state/AuthContext.tsx';
import { useAsync } from '../hooks/useAsync.ts';
import { availabilityLabel, countAvailability, firstDateWithSlots, summarizeDays } from '../features/visa/availability.ts';
import { datesInMonthFrom, monthOf, shiftMonth } from '../features/visa/calendar.ts';
import { displayCode } from '../features/visa/labels.ts';
import { slotTimeRange, zoneLabel } from '../features/visa/time.ts';
import { isIsoDate, longDate, todayIn } from '../lib/dates.ts';
import { describeError } from '../lib/errors.ts';
import { price } from '../lib/format.ts';
import { AppointmentCalendar } from '../components/visa/AppointmentCalendar.tsx';
import { SimulatedTag, VisaNotice } from '../components/visa/VisaNotice.tsx';
import { Button, ButtonLink } from '../components/ui/Button.tsx';
import { StateMessage } from '../components/ui/StateMessage.tsx';

const CATEGORY_ORDER = ['F-1', 'B1-B2', 'H-1B'];
const CATEGORY_ICONS: Record<string, typeof Plane> = { 'F-1': GraduationCap, 'B1-B2': Plane, 'H-1B': Briefcase };
const DEFAULT_ZONE = 'Asia/Kolkata';
const INVENTORY_REFRESH_MS = 20_000;

function sortCategories(categories: readonly VisaCategory[]): VisaCategory[] {
  const rank = (code: string) => (CATEGORY_ORDER.includes(code) ? CATEGORY_ORDER.indexOf(code) : CATEGORY_ORDER.length);
  return [...categories].sort((a, b) => rank(a.code) - rank(b.code) || a.name.localeCompare(b.name));
}

function pick<T>(items: readonly T[] | undefined, requested: string | null, id: (item: T) => number): T | undefined {
  if (!items || items.length === 0) return undefined;
  return items.find((item) => String(id(item)) === requested) ?? items[0];
}

/** Category, consulate, month and date live in the URL so discovery survives reloads and Back. */
export function AppointmentsPage() {
  const { api } = useAuth();
  const [params, setParams] = useSearchParams();
  const categories = useAsync(() => api.visaCategories(), [api]);
  const consulates = useAsync(() => api.visaConsulates(), [api]);

  const sortedCategories = useMemo(() => sortCategories(categories.data ?? []), [categories.data]);
  const category = pick(sortedCategories, params.get('category'), (item) => item.categoryId);
  const consulate = pick(consulates.data, params.get('consulate'), (item) => item.consulateId);
  const timeZone = consulate?.timeZone ?? DEFAULT_ZONE;
  const today = todayIn(timeZone);
  const requestedMonth = params.get('month');
  const month = requestedMonth && /^\d{4}-\d{2}$/.test(requestedMonth) && requestedMonth >= monthOf(today) ? requestedMonth : monthOf(today);
  const queryDates = useMemo(() => datesInMonthFrom(month, today), [month, today]);

  const update = (changes: Record<string, string | null>) => {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [key, value] of Object.entries(changes)) {
          if (value === null) next.delete(key);
          else next.set(key, value);
        }
        return next;
      },
      { replace: true },
    );
  };

  // One request per remaining day of the month: a category is offered only at some times, so a
  // day is marked available only when the API returns a slot for it.
  const slots = useAsync<Record<string, VisaSlot[]>>(
    () =>
      category && consulate
        ? Promise.all(
            queryDates.map(async (date) => [date, await api.visaSlots({ consulateId: consulate.consulateId, categoryId: category.categoryId, date })] as const),
          ).then((entries) => Object.fromEntries(entries))
        : new Promise<never>(() => {}),
    [api, category?.categoryId, consulate?.consulateId, queryDates.join(',')],
  );
  const slotIds = useMemo(() => Object.values(slots.data ?? {}).flat().map((slot) => slot.slotId), [slots.data]);
  const inventories = useAsync<Record<number, VisaInventory>>(
    () => Promise.all(slotIds.map((id) => api.visaInventory(id))).then((list) => Object.fromEntries(list.map((inventory) => [inventory.slotId, inventory]))),
    [api, slotIds.join(',')],
  );

  useEffect(() => {
    if (slotIds.length === 0) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') inventories.reload();
    }, INVENTORY_REFRESH_MS);
    return () => clearInterval(timer);
  }, [slotIds.length, inventories.reload]);

  const slotsLoaded = slots.status === 'success';
  const summary = useMemo(
    () => (slots.status === 'success' ? summarizeDays(slots.data, inventories.data ?? {}) : {}),
    [slots.status, slots.data, inventories.data],
  );
  const requestedDate = params.get('date');
  const selectedDate =
    isIsoDate(requestedDate) && requestedDate >= today && monthOf(requestedDate) === month && (summary[requestedDate]?.slots ?? 0) > 0
      ? requestedDate
      : firstDateWithSlots(queryDates, summary);
  const daySlots = selectedDate ? (slots.data?.[selectedDate] ?? []) : [];
  const monthHasSlots = slotsLoaded && Object.values(slots.data ?? {}).some((list) => list.length > 0);

  if ((categories.status === 'error' && !categories.data) || (consulates.status === 'error' && !consulates.data)) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-20">
        <StateMessage
          block
          tone="error"
          title="Appointments could not be loaded"
          testId="appointments-error"
          action={<Button onClick={() => { categories.reload(); consulates.reload(); }}>Try again</Button>}
        >
          {describeError(categories.error ?? consulates.error)}
        </StateMessage>
      </div>
    );
  }

  const catalogLoaded = categories.status === 'success' && consulates.status === 'success';
  if (catalogLoaded && (sortedCategories.length === 0 || (consulates.data?.length ?? 0) === 0)) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-20">
        <StateMessage block title="No appointment catalog on this stack" testId="appointments-empty-catalog">
          The visa demo catalog is seeded only when FAIRSHOT_VISA_DEMO_SEED is enabled for the local stack.
        </StateMessage>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl px-4 pt-10 pb-20 sm:px-6 sm:pt-14">
      <motion.header initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }} className="max-w-3xl">
        <p className="eyebrow flex items-center gap-2 text-mist-400">
          <CalendarSearch className="size-3.5 text-teal-500" aria-hidden />
          Appointment discovery
        </p>
        <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-mist-50 sm:text-5xl">Find an interview appointment</h1>
        <p className="mt-3 text-base leading-relaxed text-mist-400">
          Choose a visa category and a consular location, then pick a day. Times are shown in India Standard Time (IST).
          Every release is protected by a randomized waiting room, so there is nothing to gain by refreshing.
        </p>
      </motion.header>

      <div className="mt-10 grid gap-8 lg:grid-cols-[21rem_1fr]">
        <div className="space-y-8">
          <fieldset>
            <legend className="eyebrow text-mist-400">1 · Visa category</legend>
            <div className="mt-3 grid gap-2" data-testid="category-options">
              {catalogLoaded
                ? sortedCategories.map((item) => {
                    const Icon = CATEGORY_ICONS[item.code] ?? Plane;
                    const active = item.categoryId === category?.categoryId;
                    return (
                      <label
                        key={item.categoryId}
                        data-testid={`category-option-${item.code}`}
                        className={`flex cursor-pointer items-center gap-3 rounded-2xl border p-4 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-teal-400 ${
                          active ? 'border-[#0F1720] bg-[#0F1720] text-white' : 'border-ink-700 bg-ink-850 hover:border-ink-600'
                        }`}
                      >
                        <input
                          type="radio"
                          name="category"
                          className="sr-only"
                          checked={active}
                          onChange={() => update({ category: String(item.categoryId), date: null })}
                        />
                        <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${active ? 'bg-white/10 text-teal-300' : 'bg-ink-800 text-teal-500'}`}>
                          <Icon className="size-5" aria-hidden />
                        </span>
                        <span className="min-w-0">
                          <span className={`block font-display text-lg font-semibold ${active ? 'text-white' : 'text-mist-50'}`}>{displayCode(item.code)}</span>
                          <span className={`block truncate text-xs ${active ? 'text-slate-300' : 'text-mist-400'}`}>{item.name}</span>
                        </span>
                      </label>
                    );
                  })
                : [0, 1, 2].map((key) => <div key={key} className="skeleton h-[4.5rem]" />)}
            </div>
          </fieldset>

          <fieldset>
            <legend className="eyebrow text-mist-400">2 · Consular location</legend>
            <div className="mt-3 grid gap-2" data-testid="consulate-options">
              {catalogLoaded
                ? (consulates.data ?? []).map((item: VisaConsulate) => {
                    const active = item.consulateId === consulate?.consulateId;
                    return (
                      <label
                        key={item.consulateId}
                        data-testid={`consulate-option-${item.consulateId}`}
                        data-city={item.city}
                        className={`flex cursor-pointer items-center gap-3 rounded-2xl border px-4 py-3 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-teal-400 ${
                          active ? 'border-teal-500 bg-teal-500/8 ring-1 ring-teal-500' : 'border-ink-700 bg-ink-850 hover:border-ink-600'
                        }`}
                      >
                        <input
                          type="radio"
                          name="consulate"
                          className="sr-only"
                          checked={active}
                          onChange={() => update({ consulate: String(item.consulateId), date: null })}
                        />
                        <Building2 className={`size-4 shrink-0 ${active ? 'text-teal-500' : 'text-mist-400'}`} aria-hidden />
                        <span className="min-w-0">
                          <span className="block font-semibold text-mist-50">{item.city}</span>
                          <span className="block truncate text-xs text-mist-400">{item.name}</span>
                        </span>
                      </label>
                    );
                  })
                : [0, 1, 2, 3, 4].map((key) => <div key={key} className="skeleton h-14" />)}
            </div>
          </fieldset>
        </div>

        <section aria-label="Choose a date and time" className="surface min-w-0 p-5 sm:p-7">
          <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_21rem]">
            <div>
              <p className="eyebrow text-mist-400">3 · Date</p>
              <div className="mt-3">
                <AppointmentCalendar
                  month={month}
                  onMonthChange={(next) => update({ month: next, date: null })}
                  today={today}
                  selected={selectedDate}
                  onSelect={(date) => update({ date })}
                  summary={summary}
                  loading={slots.status === 'loading'}
                />
              </div>
            </div>

            <div className="min-w-0" aria-live="polite">
              <div className="flex items-center justify-between gap-3">
                <p className="eyebrow text-mist-400">4 · Time ({zoneLabel(timeZone)})</p>
                {slotIds.length > 0 && (
                  <button
                    type="button"
                    onClick={inventories.reload}
                    className="inline-flex items-center gap-1 rounded text-xs text-mist-400 hover:text-mist-50"
                    data-testid="refresh-availability"
                  >
                    <RefreshCw className={`size-3.5 ${inventories.status === 'loading' ? 'animate-spin' : ''}`} aria-hidden />
                    Refresh
                  </button>
                )}
              </div>
              <div className="mt-3">
                {slots.status === 'error' ? (
                  <StateMessage tone="error" title="Times could not be loaded" testId="slots-error" action={<Button size="sm" onClick={slots.reload}>Try again</Button>}>
                    {describeError(slots.error)}
                  </StateMessage>
                ) : !slotsLoaded ? (
                  <div className="space-y-3" aria-busy data-testid="slots-loading">
                    <span className="sr-only">Loading appointment times</span>
                    {[0, 1].map((key) => <div key={key} className="skeleton h-36" />)}
                  </div>
                ) : !monthHasSlots ? (
                  <StateMessage
                    title="No appointments this month"
                    testId="slots-empty"
                    action={<Button size="sm" variant="secondary" onClick={() => update({ month: shiftMonth(month, 1), date: null })}>Check next month</Button>}
                  >
                    {category ? displayCode(category.code) : 'This category'} is not offered at {consulate?.city ?? 'this location'} on any remaining day of this month. Try another
                    location or category.
                  </StateMessage>
                ) : (
                  <>
                    {selectedDate && <p className="mb-3 font-display text-lg font-semibold text-mist-50" data-testid="selected-date">{longDate(selectedDate)}</p>}
                    <ul className="space-y-3" data-testid="slot-list">
                      {daySlots.map((slot) => (
                        <SlotCard key={slot.slotId} slot={slot} inventory={inventories.data?.[slot.slotId]} inventoryError={inventories.status === 'error'} />
                      ))}
                    </ul>
                  </>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>

      <VisaNotice className="mt-10" disclaimer={category?.disclaimer} />
    </div>
  );
}

function SlotCard({ slot, inventory, inventoryError }: { slot: VisaSlot; inventory: VisaInventory | undefined; inventoryError: boolean }) {
  const availability = inventory ? countAvailability(inventory.units) : null;
  const full = availability !== null && availability.available === 0;
  return (
    <li
      data-testid="slot-card"
      data-slot-id={slot.slotId}
      data-available={availability?.available ?? ''}
      className="rounded-2xl border border-ink-700 bg-ink-900 p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <p className="font-display text-lg leading-snug font-semibold text-mist-50" data-testid="slot-time">
          {slotTimeRange(slot.localStartsAt, slot.localEndsAt, slot.timeZone)}
        </p>
        {slot.protected && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#0F1720] px-2 py-1 text-[0.65rem] font-semibold tracking-wide text-teal-300 uppercase" data-testid="slot-protected">
            <ShieldCheck className="size-3" aria-hidden /> Protected
          </span>
        )}
      </div>
      <div className="mt-3">
        {availability ? (
          <>
            <div className="flex items-baseline justify-between text-sm">
              <span className={full ? 'font-medium text-amber-700' : 'font-medium text-teal-500'} data-testid="slot-availability">{availabilityLabel(availability)}</span>
              <span className="text-xs text-mist-400">capacity {availability.total}</span>
            </div>
            <div className="mt-2 flex gap-1" aria-hidden>
              {inventory!.units.map((unit) => (
                <span key={unit.seatId} className={`h-1.5 flex-1 rounded-full ${unit.status === 'AVAILABLE' ? 'bg-teal-500' : 'bg-ink-700'}`} />
              ))}
            </div>
          </>
        ) : inventoryError ? (
          <p className="text-sm text-mist-400">Availability unavailable right now.</p>
        ) : (
          <div className="skeleton h-6" aria-label="Loading availability" />
        )}
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-mist-200">
          {price(slot.fee.amount)} <span className="text-xs text-mist-400">fee</span> <SimulatedTag />
        </p>
        <ButtonLink to={`/appointments/${slot.slotId}`} size="sm" data-testid={`slot-open-${slot.slotId}`} aria-label={`Open the waiting room for ${slotTimeRange(slot.localStartsAt, slot.localEndsAt, slot.timeZone)}`}>
          {slot.protected ? 'Enter waiting room' : 'View'} <ArrowRight className="size-4" aria-hidden />
        </ButtonLink>
      </div>
    </li>
  );
}
