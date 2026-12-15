import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatMmSs, remainingSeconds } from './countdown.ts';

describe('admission countdown', () => {
  it('counts whole seconds left and clamps at zero', () => {
    const now = new Date('2026-11-02T12:00:00.000Z');
    assert.equal(remainingSeconds('2026-11-02T12:02:00.000Z', now), 120);
    assert.equal(remainingSeconds('2026-11-02T12:00:00.900Z', now), 0);
    assert.equal(remainingSeconds('2026-11-02T11:59:00.000Z', now), 0);
  });

  it('applies optional client/server skew', () => {
    const now = new Date('2026-11-02T12:00:00.000Z');
    // Client clock is 5 s behind the server: effective now is 12:00:05.
    assert.equal(remainingSeconds('2026-11-02T12:00:10.000Z', now, 5_000), 5);
    assert.equal(remainingSeconds('2026-11-02T12:00:04.000Z', now, 5_000), 0);
  });

  it('formats mm:ss with unpadded minutes', () => {
    assert.equal(formatMmSs(125), '2:05');
    assert.equal(formatMmSs(60), '1:00');
    assert.equal(formatMmSs(9), '0:09');
    assert.equal(formatMmSs(0), '0:00');
    assert.equal(formatMmSs(-3), '0:00');
  });
});
