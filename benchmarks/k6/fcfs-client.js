// k6 client for first-come-first-served: Cinéva's booking API, no queue. Browse the public seat map,
// hold one AVAILABLE seat, pay. Everything shared with the FairShot client is in common.js.

import { availableSeats, between, BASE_URL, chooseDropTime, errorCode, pause, runSession, send, SHOWTIME_ID } from './common.js';

export { options } from './common.js';

export function setup() {
    return { t0: chooseDropTime() };
}

function obtainHold(p, rand, deadline) {
    while (Date.now() < deadline) {
        const seats = availableSeats(p);
        if (seats === null || seats.length === 0) {
            pause(between(rand, p.refreshMs));
            continue;
        }
        pause(between(rand, p.thinkMs));
        const seatId = seats[Math.floor(rand() * seats.length)];
        const res = send(p, 'POST', `${BASE_URL}/showtimes/${SHOWTIME_ID}/holds`,
            JSON.stringify({ seatIds: [seatId] }), 'hold', true);
        if (res.status === 201) {
            return { holdId: res.json().holdId };
        }
        const code = errorCode(res);
        if (code !== 'SEATS_UNAVAILABLE' && code !== 'SEATS_BUSY') {
            return { outcome: `hold_error_${code || res.status}` };
        }
        pause(between(rand, p.retryMs));
    }
    return { outcome: 'no_hold' };
}

export default function (data) {
    runSession(data.t0, obtainHold);
}
