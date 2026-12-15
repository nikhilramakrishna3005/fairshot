import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { VisaInventory, VisaSlot } from '../../api/types.ts';
import { ApiError } from '../../api/client.ts';
import {
  availabilityLabel,
  countAvailability,
  firstDateWithSlots,
  interviewSlotName,
  summarizeDays,
  unitNumber,
} from './availability.ts';
import { datesInMonthFrom, monthGrid, monthOf, monthTitle, moveDate, shiftMonth } from './calendar.ts';
import { describeVisaHoldError } from './holdCopy.ts';
import { isLateRegistration, journeyStep, remainingFraction } from './journey.ts';
import { displayCode, factsFromSlot, unitAsSeat, unitStatusLabel } from './labels.ts';
import { instantClock, slotDate, slotTime, slotTimeRange, wallClock, zoneLabel } from './time.ts';

function slot(slotId: number, localStartsAt = '2026-12-16T09:00:00+05:30'): VisaSlot {
  return {
    slotId,
    consulate: { id: 6, name: 'Consulate (simulated)', timeZone: 'Asia/Kolkata' },
    category: { id: 9, code: 'F-1', name: 'F-1 student visa (simulated)' },
    startsAt: '2026-12-16T03:30:00Z',
    endsAt: '2026-12-16T04:15:00Z',
    localStartsAt,
    localEndsAt: '2026-12-16T09:45:00+05:30',
    timeZone: 'Asia/Kolkata',
    capacity: 2,
    fee: { amount: 185, currency: 'USD' },
    protected: true,
    disclaimer: 'simulation',
    reservationDomain: 'VISA',
  };
}

function inventory(slotId: number, statuses: VisaInventory['units'][number]['status'][]): VisaInventory {
  return {
    slotId,
    units: statuses.map((status, index) => ({ seatId: slotId * 10 + index, label: `A${index + 1}`, status, fee: 185 })),
    disclaimer: 'simulation',
    reservationDomain: 'VISA',
  };
}

describe('visa time formatting', () => {
  it('reads the wall clock the API resolved in the consulate zone, ignoring the browser zone', () => {
    assert.deepEqual(wallClock('2026-12-16T09:00:00+05:30'), { date: '2026-12-16', time: '09:00:00' });
    assert.deepEqual(wallClock('2026-12-16T10:30+05:30'), { date: '2026-12-16', time: '10:30:00' });
    assert.equal(wallClock('not a time'), null);
  });

  it('labels Asia/Kolkata as IST and falls back to Intl or the zone id', () => {
    assert.equal(zoneLabel('Asia/Kolkata'), 'IST');
    assert.equal(zoneLabel('Asia/Calcutta'), 'IST');
    assert.equal(zoneLabel('UTC'), 'UTC');
    assert.equal(zoneLabel('Not/AZone'), 'Not/AZone');
  });

  it('formats slot times and dates in IST', () => {
    assert.equal(slotTime('2026-12-16T12:00:00+05:30', 'Asia/Kolkata'), '12:00 PM IST');
    assert.equal(slotTimeRange('2026-12-16T10:30:00+05:30', '2026-12-16T11:15:00+05:30', 'Asia/Kolkata'), '10:30 AM – 11:15 AM IST');
    assert.equal(slotDate('2026-12-16T09:00:00+05:30'), 'Wednesday, December 16');
  });

  it('shows an instant in the consulate zone', () => {
    // 18:42 UTC is 00:12 the next day in India.
    assert.equal(instantClock('2026-12-15T18:42:37Z', 'Asia/Kolkata'), '12:12 AM IST');
    assert.equal(instantClock('garbage', 'Asia/Kolkata'), 'garbage');
  });
});

describe('appointment calendar', () => {
  it('builds Monday-first weeks with blank padding', () => {
    const weeks = monthGrid('2026-12');
    // 1 December 2026 is a Tuesday.
    assert.deepEqual(weeks[0], [null, '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
    assert.equal(weeks.at(-1)!.at(-1), null);
    assert.equal(weeks.flat().filter(Boolean).length, 31);
    assert.ok(weeks.every((week) => week.length === 7));
  });

  it('shifts months across year boundaries and titles them', () => {
    assert.equal(shiftMonth('2026-12', 1), '2027-01');
    assert.equal(shiftMonth('2027-01', -1), '2026-12');
    assert.equal(monthOf('2026-12-16'), '2026-12');
    assert.equal(monthTitle('2026-12'), 'December 2026');
  });

  it('lists only the dates worth querying: in the month and not in the past', () => {
    const dates = datesInMonthFrom('2026-12', '2026-12-28');
    assert.deepEqual(dates, ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']);
    assert.deepEqual(datesInMonthFrom('2026-11', '2026-12-28'), []);
  });

  it('moves focus with the date-grid keys', () => {
    assert.equal(moveDate('2026-12-16', 'ArrowRight'), '2026-12-17');
    assert.equal(moveDate('2026-12-01', 'ArrowLeft'), '2026-11-30');
    assert.equal(moveDate('2026-12-16', 'ArrowDown'), '2026-12-23');
    assert.equal(moveDate('2026-12-16', 'ArrowUp'), '2026-12-09');
    assert.equal(moveDate('2026-12-16', 'Home'), '2026-12-14');
    assert.equal(moveDate('2026-12-16', 'End'), '2026-12-20');
    assert.equal(moveDate('2027-01-31', 'PageUp'), '2026-12-31');
    assert.equal(moveDate('2027-01-31', 'PageDown'), '2027-02-28');
    assert.equal(moveDate('2026-12-16', 'Enter'), null);
  });
});

describe('appointment availability', () => {
  it('counts only AVAILABLE units as open', () => {
    assert.deepEqual(countAvailability(inventory(1, ['AVAILABLE', 'HELD']).units), { available: 1, total: 2 });
    assert.deepEqual(countAvailability(inventory(1, ['RELEASED', 'OFFERED', 'BOOKED']).units), { available: 0, total: 3 });
  });

  it('labels availability honestly', () => {
    assert.equal(availabilityLabel({ available: 2, total: 2 }), '2 of 2 open');
    assert.equal(availabilityLabel({ available: 0, total: 2 }), 'Fully reserved');
    assert.equal(availabilityLabel({ available: 0, total: 0 }), 'No capacity published');
  });

  it('summarizes days only from returned slots and waits for every inventory', () => {
    const slotsByDate = { '2026-12-16': [slot(1), slot(2)], '2026-12-17': [], '2026-12-18': [slot(3)] };
    const partial = summarizeDays(slotsByDate, { 1: inventory(1, ['AVAILABLE', 'BOOKED']), 3: inventory(3, ['HELD', 'HELD']) });
    assert.deepEqual(partial['2026-12-16'], { slots: 2, availability: null });
    assert.deepEqual(partial['2026-12-17'], { slots: 0, availability: { available: 0, total: 0 } });
    assert.deepEqual(partial['2026-12-18'], { slots: 1, availability: { available: 0, total: 2 } });

    const full = summarizeDays(slotsByDate, {
      1: inventory(1, ['AVAILABLE', 'BOOKED']),
      2: inventory(2, ['AVAILABLE', 'AVAILABLE']),
      3: inventory(3, ['HELD', 'HELD']),
    });
    assert.deepEqual(full['2026-12-16'], { slots: 2, availability: { available: 3, total: 4 } });
  });

  it('picks the first date that has a real slot', () => {
    const summary = summarizeDays({ '2026-12-16': [], '2026-12-17': [slot(4)] }, {});
    assert.equal(firstDateWithSlots(['2026-12-15', '2026-12-16', '2026-12-17'], summary), '2026-12-17');
    assert.equal(firstDateWithSlots(['2026-12-15'], summary), null);
  });

  it('names units by position, never by cinema rows', () => {
    assert.equal(unitNumber('A2'), 2);
    assert.equal(unitNumber('B10'), 10);
    assert.equal(unitNumber('room'), null);
    assert.equal(interviewSlotName(2), 'Interview slot 2');
    assert.equal(interviewSlotName(null, 'X'), 'Interview slot X');
  });
});

describe('visa waiting-room journey', () => {
  it('maps queue states to journey steps', () => {
    assert.equal(journeyStep({ kind: 'registration_open', opensAt: 'a', windowClosesAt: 'b' }), 'join');
    assert.equal(journeyStep({ kind: 'waiting_for_draw', band: 'OPENING', joinedAt: 'a' }), 'draw');
    assert.equal(journeyStep({ kind: 'queue_position_assigned', band: 'LATE', rank: 3, position: 2 }), 'admission');
    assert.equal(journeyStep({ kind: 'admitted', admissionId: 'x', expiresAt: 'y' }), 'reserve');
    assert.equal(journeyStep({ kind: 'exclusive_offer', seatId: 1, expiresAt: 'y', entryStatus: 'OFFERED' }), 'reserve');
    assert.equal(journeyStep({ kind: 'sale_closed' }), null);
    assert.equal(journeyStep({ kind: 'loading' }), null);
  });

  it('detects late registration once the opening window has closed', () => {
    const queue = { windowClosesAt: '2026-12-15T18:47:37Z' };
    assert.equal(isLateRegistration(queue, new Date('2026-12-15T18:47:36Z')), false);
    assert.equal(isLateRegistration(queue, new Date('2026-12-15T18:47:37Z')), true);
  });

  it('computes the remaining fraction of a window', () => {
    const now = new Date('2026-12-15T18:45:00Z');
    assert.equal(remainingFraction('2026-12-15T18:44:00Z', '2026-12-15T18:46:00Z', now), 0.5);
    assert.equal(remainingFraction('2026-12-15T18:40:00Z', '2026-12-15T18:41:00Z', now), 0);
    assert.equal(remainingFraction('2026-12-15T18:46:00Z', '2026-12-15T18:46:00Z', now), 0);
  });
});

describe('visa hold errors', () => {
  it('uses appointment wording and flags inventory changes', () => {
    const taken = describeVisaHoldError(new ApiError(409, 'SEATS_UNAVAILABLE', 'taken', { seatIds: [1] }));
    assert.equal(taken?.title, 'That interview slot was just taken');
    assert.equal(taken?.inventoryChanged, true);
    assert.doesNotMatch(JSON.stringify(taken), /seat|ticket|showtime/i);
    assert.equal(describeVisaHoldError(new ApiError(409, 'ADMISSION_EXPIRED', 'x'))?.title, 'Your admission expired');
  });

  it('leaves ACTIVE_HOLD_EXISTS to the resume/release UI', () => {
    assert.equal(describeVisaHoldError(new ApiError(409, 'ACTIVE_HOLD_EXISTS', 'x', { holdId: 'h' })), null);
  });

  it('describes network failures and unknown errors', () => {
    assert.equal(describeVisaHoldError(new ApiError(0, 'NETWORK_ERROR', 'x'))?.title, 'Connection lost');
    assert.equal(describeVisaHoldError(new Error('boom'))?.title, 'The appointment could not be reserved');
  });
});

describe('visa labels', () => {
  it('shows category codes the way applicants write them', () => {
    assert.equal(displayCode('B1-B2'), 'B1/B2');
    assert.equal(displayCode('F-1'), 'F-1');
  });

  it('describes unit statuses without cinema wording', () => {
    assert.equal(unitStatusLabel('AVAILABLE'), 'Open');
    assert.equal(unitStatusLabel('OFFERED'), 'Held for the line');
    assert.equal(unitStatusLabel('RELEASED'), 'Held for the line');
    assert.equal(unitStatusLabel('BOOKED'), 'Reserved');
  });

  it('maps an inventory unit to the checkout session shape', () => {
    assert.deepEqual(unitAsSeat({ seatId: 323, label: 'A2', status: 'AVAILABLE', fee: 185 }), {
      seatId: 323,
      rowLabel: 'A',
      seatNumber: 2,
      category: 'STANDARD',
      price: 185,
      status: 'AVAILABLE',
    });
  });

  it('builds appointment facts from a slot in the consulate zone', () => {
    assert.deepEqual(factsFromSlot(slot(1), 'Simulated address'), {
      category: 'F-1 student visa (simulated)',
      consulate: 'Consulate (simulated)',
      address: 'Simulated address',
      date: '2026-12-16',
      startTime: '09:00:00',
      endTime: '09:45:00',
      timeZone: 'Asia/Kolkata',
    });
    assert.equal(factsFromSlot(slot(2, 'bad'), null), null);
  });
});
