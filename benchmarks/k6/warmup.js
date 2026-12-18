// Warms up a freshly started backend before each run, identically for both policies. It uses the
// first-come-first-served paths both policies share (seat map, hold, payment, release) and no queue or
// offer endpoint. The run state is cleared afterwards, so nothing here reaches a result.
//
// Environment: BASE_URL, SHOWTIME_ID, BENCH_PASSWORD, WARMUP_SECONDS.

import http from 'k6/http';
import encoding from 'k6/encoding';

const SHOWTIME = `${__ENV.BASE_URL}/showtimes/${__ENV.SHOWTIME_ID}`;

export const options = { vus: 20, duration: `${__ENV.WARMUP_SECONDS}s`, systemTags: ['status'] };

export default function () {
    const username = `bench.u${String(__VU).padStart(4, '0')}`;
    const headers = {
        Authorization: `Basic ${encoding.b64encode(`${username}:${__ENV.BENCH_PASSWORD}`)}`,
        'Content-Type': 'application/json',
    };
    const params = { headers, responseCallback: http.expectedStatuses({ min: 200, max: 499 }) };
    const seats = http.get(`${SHOWTIME}/seats`, params).json().seats.filter((s) => s.status === 'AVAILABLE');
    if (seats.length === 0) {
        return;
    }
    const seatId = seats[Math.floor(Math.random() * seats.length)].seatId;
    const hold = http.post(`${SHOWTIME}/holds`, JSON.stringify({ seatIds: [seatId] }), params);
    if (hold.status !== 201) {
        return;
    }
    const holdUrl = `${__ENV.BASE_URL}/holds/${hold.json().holdId}`;
    // One booking per virtual user; every later payment is declined and the seat released for reuse.
    const scenario = __ITER === 0 ? 'SUCCESS' : 'DECLINE';
    http.post(`${holdUrl}/payment`, JSON.stringify({ scenario }),
        { headers: Object.assign({ 'Idempotency-Key': `warmup-${__VU}-${__ITER}` }, headers), responseCallback: params.responseCallback });
    if (scenario === 'DECLINE') {
        http.del(holdUrl, null, params);
    }
}
