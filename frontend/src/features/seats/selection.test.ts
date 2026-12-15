import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SeatMapEntry, SeatStatus } from '../../api/types.ts';
import {
  canSelectAnother,
  isSeatSelectable,
  markUnavailable,
  maxSeatsForSale,
  PROTECTED_MAX_SEATS,
  reconcileSelection,
  total,
} from './selection.ts';

const seat = (seatId: number, status: SeatStatus = 'AVAILABLE', price = 12.5): SeatMapEntry => ({
  seatId,
  rowLabel: 'A',
  seatNumber: seatId,
  category: 'STANDARD',
  price,
  status,
});

describe('seat selection', () => {
  it('drops selected seats that became held or booked', () => {
    const { kept, lost } = reconcileSelection(new Set([1, 2, 3]), [seat(1), seat(2, 'HELD'), seat(3, 'BOOKED')]);
    assert.deepEqual([...kept], [1]);
    assert.deepEqual(lost.map((s) => s.seatId), [2, 3]);
  });

  it('drops RELEASED and OFFERED seats from the selection', () => {
    const { kept, lost } = reconcileSelection(
      new Set([1, 2, 3]),
      [seat(1), seat(2, 'RELEASED'), seat(3, 'OFFERED')],
    );
    assert.deepEqual([...kept], [1]);
    assert.deepEqual(lost.map((s) => s.seatId), [2, 3]);
  });

  it('totals prices exactly', () => {
    assert.equal(total([seat(1, 'AVAILABLE', 12.5), seat(2, 'AVAILABLE', 12.5), seat(3, 'AVAILABLE', 16)]), 41);
    assert.equal(total([{ price: 0.1 }, { price: 0.2 }]), 0.3);
  });

  it('marks conflicting seats unavailable', () => {
    const seats = markUnavailable([seat(1), seat(2), seat(3, 'BOOKED')], [2, 3]);
    assert.deepEqual(seats.map((s) => s.status), ['AVAILABLE', 'HELD', 'BOOKED']);
  });

  it('leaves RELEASED and OFFERED unchanged when marking unavailable', () => {
    const seats = markUnavailable([seat(1, 'RELEASED'), seat(2, 'OFFERED'), seat(3)], [1, 2, 3]);
    assert.deepEqual(seats.map((s) => s.status), ['RELEASED', 'OFFERED', 'HELD']);
  });

  it('treats only AVAILABLE seats as selectable', () => {
    assert.equal(isSeatSelectable(seat(1)), true);
    assert.equal(isSeatSelectable(seat(2, 'HELD')), false);
    assert.equal(isSeatSelectable(seat(3, 'BOOKED')), false);
    assert.equal(isSeatSelectable(seat(4, 'RELEASED')), false);
    assert.equal(isSeatSelectable(seat(5, 'OFFERED')), false);
  });

  it('caps protected sales at one seat', () => {
    assert.equal(PROTECTED_MAX_SEATS, 1);
    assert.equal(maxSeatsForSale(true), 1);
    assert.equal(maxSeatsForSale(false), 10);
    assert.equal(canSelectAnother(0, true), true);
    assert.equal(canSelectAnother(1, true), false);
    assert.equal(canSelectAnother(9, false), true);
    assert.equal(canSelectAnother(10, false), false);
  });
});
