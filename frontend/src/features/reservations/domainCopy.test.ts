import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { copyFor, domainOf, outcomeMessage } from './domainCopy.ts';

describe('reservation domain copy', () => {
  it('reads the persisted domain and treats a missing field as MOVIE', () => {
    assert.equal(domainOf({ reservationDomain: 'VISA' }), 'VISA');
    assert.equal(domainOf({ reservationDomain: 'MOVIE' }), 'MOVIE');
    assert.equal(domainOf({}), 'MOVIE');
    assert.equal(domainOf(null), 'MOVIE');
  });

  it('keeps the movie wording and gives appointments no cinema terminology', () => {
    const movie = copyFor('MOVIE');
    assert.equal(movie.holdCountdownLabel, 'Seats held for');
    assert.equal(movie.unitName({ rowLabel: 'C', seatNumber: 5 }), 'Seat C5');
    assert.equal(movie.againPath(7), '/showtimes/7/seats');

    const visa = copyFor('VISA');
    assert.equal(visa.unitName({ rowLabel: 'A', seatNumber: 2 }), 'Interview slot 2');
    assert.equal(visa.againPath(7), '/appointments/7');
    const { unitName: _unit, againPath: _path, ...text } = visa;
    assert.doesNotMatch(JSON.stringify(text), /\bseats?\b|ticket|showtime|screen|movie/i);
  });

  it('rewords payment outcomes for appointments without changing their kind', () => {
    const expired = { kind: 'expired', message: 'Your hold expired and the seats were released. No payment was taken.' } as const;
    assert.equal(outcomeMessage(expired, 'MOVIE'), expired.message);
    assert.match(outcomeMessage(expired, 'VISA'), /interview slot was released/);

    const busy = { kind: 'ambiguous', code: 'SEATS_BUSY', message: 'The seats are busy for a moment.' } as const;
    assert.doesNotMatch(outcomeMessage(busy, 'VISA'), /seat/i);
    assert.equal(outcomeMessage(busy, 'MOVIE'), busy.message);

    const blocked = { kind: 'blocked', code: 'FORBIDDEN', message: 'Theater admin accounts cannot buy tickets.' } as const;
    assert.match(outcomeMessage(blocked, 'VISA'), /cannot reserve appointments/);
    const notActive = { kind: 'blocked', code: 'HOLD_NOT_ACTIVE', message: 'This hold is no longer active.' } as const;
    assert.equal(outcomeMessage(notActive, 'VISA'), notActive.message);

    const declined = { kind: 'declined', message: 'Your payment was declined. No booking was made.' } as const;
    assert.equal(outcomeMessage(declined, 'VISA'), declined.message);
    assert.equal(outcomeMessage({ kind: 'pending', paymentId: 'p' }, 'VISA'), '');
  });
});
