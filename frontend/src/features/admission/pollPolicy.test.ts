import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { EntryView } from '../../api/types.ts';
import { ENTRY_POLL_MS, shouldPollQueueEntry } from './pollPolicy.ts';

const entry = (status: EntryView['status']): EntryView => ({
  showtimeId: 1,
  status,
  band: 'OPENING',
  rank: 1,
  position: 1,
  joinedAt: '2026-11-02T12:00:00.000Z',
  drawCompleted: true,
  admission: null,
});

describe('shouldPollQueueEntry', () => {
  it('uses a 2.5s poll interval', () => {
    assert.equal(ENTRY_POLL_MS, 2_500);
  });

  it('does not poll before the customer has joined', () => {
    assert.equal(shouldPollQueueEntry(null), false);
  });

  it('polls while waiting, admitted, or offered', () => {
    assert.equal(shouldPollQueueEntry(entry('WAITING')), true);
    assert.equal(shouldPollQueueEntry(entry('ADMITTED')), true);
    assert.equal(shouldPollQueueEntry(entry('OFFERED')), true);
  });

  it('stops after terminal statuses', () => {
    assert.equal(shouldPollQueueEntry(entry('CONSUMED')), false);
    assert.equal(shouldPollQueueEntry(entry('FORFEITED')), false);
    assert.equal(shouldPollQueueEntry(entry('CLOSED')), false);
  });
});
