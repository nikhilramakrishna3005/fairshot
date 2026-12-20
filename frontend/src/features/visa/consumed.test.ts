import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { bookingForSlot, resolveConsumed, type ConsumedFacts } from './consumed.ts';

const NOW = new Date('2026-12-20T10:00:00Z');
const LATER = '2026-12-20T10:05:00Z';
const EARLIER = '2026-12-20T09:59:59Z';

function facts(overrides: Partial<ConsumedFacts>): ConsumedFacts {
  return { loaded: true, booking: null, hold: null, ...overrides };
}

describe('resolveConsumed', () => {
  it('is checking until the lookups finish, whatever was found so far', () => {
    assert.deepEqual(resolveConsumed(facts({ loaded: false, booking: { bookingId: 'b1' } }), NOW), { kind: 'checking' });
  });

  it('offers checkout only for an active hold that has not passed its deadline', () => {
    assert.deepEqual(resolveConsumed(facts({ hold: { holdId: 'h1', status: 'ACTIVE', expiresAt: LATER } }), NOW), {
      kind: 'active',
      holdId: 'h1',
      expiresAt: LATER,
    });
  });

  it('treats an ACTIVE hold past its deadline as expired, because the server expires holds lazily', () => {
    assert.deepEqual(resolveConsumed(facts({ hold: { holdId: 'h1', status: 'ACTIVE', expiresAt: EARLIER } }), NOW), { kind: 'expired' });
    assert.deepEqual(resolveConsumed(facts({ hold: { holdId: 'h1', status: 'ACTIVE', expiresAt: LATER } }), new Date(LATER)), { kind: 'expired' });
    assert.deepEqual(resolveConsumed(facts({ hold: { holdId: 'h1', status: 'ACTIVE', expiresAt: 'not a date' } }), NOW), { kind: 'expired' });
  });

  it('is released after a protected release and expired after expiry, never a checkout', () => {
    assert.deepEqual(resolveConsumed(facts({ hold: { holdId: 'h1', status: 'RELEASED', expiresAt: LATER } }), NOW), { kind: 'released' });
    assert.deepEqual(resolveConsumed(facts({ hold: { holdId: 'h1', status: 'EXPIRED', expiresAt: EARLIER } }), NOW), { kind: 'expired' });
  });

  it('is confirmed when the history has a booking for the slot, linking it, or when the hold was converted', () => {
    assert.deepEqual(resolveConsumed(facts({ booking: { bookingId: 'b1' }, hold: { holdId: 'h1', status: 'CONVERTED', expiresAt: LATER } }), NOW), {
      kind: 'confirmed',
      bookingId: 'b1',
    });
    assert.deepEqual(resolveConsumed(facts({ hold: { holdId: 'h1', status: 'CONVERTED', expiresAt: LATER } }), NOW), {
      kind: 'confirmed',
      bookingId: null,
    });
  });

  it('is unknown when this tab has no hold for the slot and no booking was found', () => {
    assert.deepEqual(resolveConsumed(facts({}), NOW), { kind: 'unknown' });
  });
});

describe('bookingForSlot', () => {
  it('finds the booking for the slot and ignores bookings for other slots', () => {
    const items = [{ showtimeId: 7, bookingId: 'b7' }, { showtimeId: 9, bookingId: 'b9' }];
    assert.equal(bookingForSlot(items, 9)?.bookingId, 'b9');
    assert.equal(bookingForSlot(items, 8), null);
  });
});
