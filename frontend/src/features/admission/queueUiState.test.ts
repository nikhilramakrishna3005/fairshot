import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { EntryView, OfferView, QueueView } from '../../api/types.ts';
import {
  deriveQueueUiState,
  errorQueueUiState,
  loadingQueueUiState,
} from './queueUiState.ts';

const opensAt = '2026-11-02T12:00:00.000Z';
const windowClosesAt = '2026-11-02T12:01:00.000Z';

const queue = (overrides: Partial<QueueView> = {}): QueueView => ({
  showtimeId: 1081,
  opensAt,
  windowClosesAt,
  drawCompleted: false,
  ...overrides,
});

const entry = (overrides: Partial<EntryView>): EntryView => ({
  showtimeId: 1081,
  status: 'WAITING',
  band: 'OPENING',
  rank: null,
  position: null,
  joinedAt: '2026-11-02T12:00:10.000Z',
  drawCompleted: false,
  admission: null,
  ...overrides,
});

const offer = (overrides: Partial<OfferView> = {}): OfferView => ({
  showtimeId: 1081,
  seatId: 261,
  expiresAt: '2026-11-02T12:05:00.000Z',
  entryStatus: 'OFFERED',
  ...overrides,
});

describe('deriveQueueUiState', () => {
  it('exposes loading and error helpers', () => {
    assert.deepEqual(loadingQueueUiState(), { kind: 'loading' });
    assert.deepEqual(errorQueueUiState('boom'), { kind: 'error', message: 'boom' });
  });

  it('treats a null queue as unprotected FCFS', () => {
    assert.deepEqual(
      deriveQueueUiState(null, null, null, new Date('2026-11-02T12:00:00.000Z')),
      { kind: 'unprotected' },
    );
  });

  it('is registration_not_open before opensAt when the customer has not joined', () => {
    assert.deepEqual(
      deriveQueueUiState(queue(), null, null, new Date('2026-11-02T11:59:59.000Z')),
      { kind: 'registration_not_open', opensAt },
    );
  });

  it('is registration_open once the window has opened and the customer has not joined', () => {
    assert.deepEqual(
      deriveQueueUiState(queue(), null, null, new Date('2026-11-02T12:00:30.000Z')),
      { kind: 'registration_open', opensAt, windowClosesAt },
    );
    assert.deepEqual(
      deriveQueueUiState(queue({ drawCompleted: true }), null, null, new Date('2026-11-02T12:02:00.000Z')),
      { kind: 'registration_open', opensAt, windowClosesAt },
    );
  });

  it('is waiting_for_draw while joined before ranks exist', () => {
    assert.deepEqual(
      deriveQueueUiState(
        queue(),
        entry({ status: 'WAITING', rank: null, drawCompleted: false }),
        null,
        new Date('2026-11-02T12:00:30.000Z'),
      ),
      { kind: 'waiting_for_draw', band: 'OPENING', joinedAt: '2026-11-02T12:00:10.000Z' },
    );
  });

  it('is queue_position_assigned when a rank exists (position may be null)', () => {
    assert.deepEqual(
      deriveQueueUiState(
        queue({ drawCompleted: true }),
        entry({
          status: 'WAITING',
          band: 'LATE',
          rank: 12,
          position: 4,
          drawCompleted: true,
        }),
        null,
        new Date('2026-11-02T12:02:00.000Z'),
      ),
      { kind: 'queue_position_assigned', band: 'LATE', rank: 12, position: 4 },
    );
    assert.deepEqual(
      deriveQueueUiState(
        queue({ drawCompleted: true }),
        entry({ status: 'WAITING', rank: 3, position: null, drawCompleted: true }),
        null,
        new Date('2026-11-02T12:02:00.000Z'),
      ),
      { kind: 'queue_position_assigned', band: 'OPENING', rank: 3, position: null },
    );
  });

  it('is waiting_for_admission when the customer is next (position 1)', () => {
    assert.deepEqual(
      deriveQueueUiState(
        queue({ drawCompleted: true }),
        entry({ status: 'WAITING', rank: 1, position: 1, drawCompleted: true }),
        null,
        new Date('2026-11-02T12:02:00.000Z'),
      ),
      { kind: 'waiting_for_admission', band: 'OPENING', rank: 1, position: 1 },
    );
  });

  it('is admitted while the grant is still live', () => {
    assert.deepEqual(
      deriveQueueUiState(
        queue({ drawCompleted: true }),
        entry({
          status: 'ADMITTED',
          rank: 2,
          drawCompleted: true,
          admission: { admissionId: 'a1', expiresAt: '2026-11-02T12:04:00.000Z' },
        }),
        null,
        new Date('2026-11-02T12:03:00.000Z'),
      ),
      { kind: 'admitted', admissionId: 'a1', expiresAt: '2026-11-02T12:04:00.000Z' },
    );
  });

  it('prefers a live exclusive offer over a still-valid admission', () => {
    assert.deepEqual(
      deriveQueueUiState(
        queue({ drawCompleted: true }),
        entry({
          status: 'ADMITTED',
          rank: 2,
          drawCompleted: true,
          admission: { admissionId: 'a1', expiresAt: '2026-11-02T12:04:00.000Z' },
        }),
        offer({ entryStatus: 'ADMITTED', expiresAt: '2026-11-02T12:03:30.000Z' }),
        new Date('2026-11-02T12:03:00.000Z'),
      ),
      {
        kind: 'exclusive_offer',
        seatId: 261,
        expiresAt: '2026-11-02T12:03:30.000Z',
        entryStatus: 'ADMITTED',
      },
    );
  });

  it('is exclusive_offer for a waiting customer with a live offer', () => {
    assert.deepEqual(
      deriveQueueUiState(
        queue({ drawCompleted: true }),
        entry({ status: 'OFFERED', rank: 5, drawCompleted: true }),
        offer({ entryStatus: 'OFFERED' }),
        new Date('2026-11-02T12:04:00.000Z'),
      ),
      {
        kind: 'exclusive_offer',
        seatId: 261,
        expiresAt: '2026-11-02T12:05:00.000Z',
        entryStatus: 'OFFERED',
      },
    );
  });

  it('is offer_or_admission_expired for FORFEITED, expired admission, or stale OFFERED', () => {
    const now = new Date('2026-11-02T12:05:00.000Z');
    assert.deepEqual(
      deriveQueueUiState(
        queue({ drawCompleted: true }),
        entry({ status: 'FORFEITED', rank: 3, drawCompleted: true }),
        null,
        now,
      ),
      { kind: 'offer_or_admission_expired' },
    );
    assert.deepEqual(
      deriveQueueUiState(
        queue({ drawCompleted: true }),
        entry({
          status: 'ADMITTED',
          rank: 3,
          drawCompleted: true,
          admission: { admissionId: 'a1', expiresAt: '2026-11-02T12:04:00.000Z' },
        }),
        null,
        now,
      ),
      { kind: 'offer_or_admission_expired' },
    );
    assert.deepEqual(
      deriveQueueUiState(
        queue({ drawCompleted: true }),
        entry({ status: 'ADMITTED', rank: 3, drawCompleted: true, admission: null }),
        null,
        now,
      ),
      { kind: 'offer_or_admission_expired' },
    );
    assert.deepEqual(
      deriveQueueUiState(
        queue({ drawCompleted: true }),
        entry({ status: 'OFFERED', rank: 5, drawCompleted: true }),
        offer({ expiresAt: '2026-11-02T12:04:00.000Z' }),
        now,
      ),
      { kind: 'offer_or_admission_expired' },
    );
  });

  it('is entitlement_consumed after the admission or offer was used', () => {
    assert.deepEqual(
      deriveQueueUiState(
        queue({ drawCompleted: true }),
        entry({ status: 'CONSUMED', rank: 1, drawCompleted: true }),
        null,
        new Date('2026-11-02T12:05:00.000Z'),
      ),
      { kind: 'entitlement_consumed' },
    );
  });

  it('is sale_closed for a CLOSED entry or when the caller marks the sale closed', () => {
    assert.deepEqual(
      deriveQueueUiState(
        queue({ drawCompleted: true }),
        entry({ status: 'CLOSED', rank: 2, drawCompleted: true }),
        null,
        new Date('2026-11-02T12:05:00.000Z'),
      ),
      { kind: 'sale_closed' },
    );
    assert.deepEqual(
      deriveQueueUiState(queue(), null, null, new Date('2026-11-02T12:00:30.000Z'), {
        saleClosed: true,
      }),
      { kind: 'sale_closed' },
    );
  });
});
