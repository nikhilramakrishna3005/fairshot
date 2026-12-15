import type { VisaInventory, VisaSlot, VisaUnit } from '../../api/types.ts';

export interface Availability {
  /** Units whose stored status is AVAILABLE: the only ones an admission can claim. */
  available: number;
  total: number;
}

/**
 * Counts open capacity from the inventory endpoint's unit statuses. HELD, BOOKED, RELEASED and
 * OFFERED units are never counted as open: on a protected release, RELEASED and OFFERED units
 * are reserved for people already in line.
 */
export function countAvailability(units: ReadonlyArray<Pick<VisaUnit, 'status'>>): Availability {
  return { available: units.filter((unit) => unit.status === 'AVAILABLE').length, total: units.length };
}

export function availabilityLabel({ available, total }: Availability): string {
  if (total === 0) return 'No capacity published';
  if (available === 0) return 'Fully reserved';
  return `${available} of ${total} open`;
}

export interface DaySummary {
  slots: number;
  /** Null until every slot's inventory for the day has loaded. */
  availability: Availability | null;
}

/** Per-date slot counts and open capacity, built only from slots and inventories the API returned. */
export function summarizeDays(
  slotsByDate: Readonly<Record<string, readonly VisaSlot[]>>,
  inventories: Readonly<Record<number, VisaInventory>>,
): Record<string, DaySummary> {
  const summary: Record<string, DaySummary> = {};
  for (const [date, slots] of Object.entries(slotsByDate)) {
    const loaded = slots.every((slot) => inventories[slot.slotId] !== undefined);
    summary[date] = {
      slots: slots.length,
      availability: loaded
        ? slots.reduce<Availability>(
            (sum, slot) => {
              const counted = countAvailability(inventories[slot.slotId]!.units);
              return { available: sum.available + counted.available, total: sum.total + counted.total };
            },
            { available: 0, total: 0 },
          )
        : null,
    };
  }
  return summary;
}

/** The first date, in order, that has at least one real slot. */
export function firstDateWithSlots(dates: readonly string[], summary: Readonly<Record<string, DaySummary>>): string | null {
  return dates.find((date) => (summary[date]?.slots ?? 0) > 0) ?? null;
}

/** Capacity units are named by their position ("A2" → 2), never by cinema rows. */
export function unitNumber(label: string): number | null {
  const match = /(\d+)$/.exec(label);
  return match ? Number(match[1]) : null;
}

export function interviewSlotName(number: number | null, fallback = ''): string {
  return number === null ? `Interview slot ${fallback}`.trim() : `Interview slot ${number}`;
}
