// k6 client for the FCFS baseline: Cinéva's current booking API, no queue.
//
// One virtual user per plan participant (benchmarks/workload/generate_plan.py). Each VU waits for
// its start time relative to the drop (t0, chosen in setup()), then wants exactly one seat:
// browse the public seat map, hold one AVAILABLE seat, and pay with the plan's payment outcomes.
// Hoarders hold and leave. Before every request the VU waits its client-side delay bucket
// (latencyMs). That models a slower client; it is not real network latency.
//
// Environment: PLAN_FILE, BASE_URL (for example http://127.0.0.1:3100/api), SHOWTIME_ID,
// BENCH_PASSWORD, RUN_ID (prefix for idempotency keys), DROP_LEAD_MS (default 5000).

import http from 'k6/http';
import { sleep } from 'k6';
import encoding from 'k6/encoding';
import { SharedArray } from 'k6/data';
import { Counter, Gauge } from 'k6/metrics';

const participants = new SharedArray('participants', () => JSON.parse(open(__ENV.PLAN_FILE)).participants);
const BASE_URL = __ENV.BASE_URL;
const SHOWTIME_ID = __ENV.SHOWTIME_ID;
const PASSWORD = __ENV.BENCH_PASSWORD;
const RUN_ID = __ENV.RUN_ID;
const DROP_LEAD_MS = Number(__ENV.DROP_LEAD_MS || 5000);
const LONGEST_SESSION_MS = Math.max(...participants.map((p) => p.startOffsetMs + p.sessionMs));

const responses = new Counter('fs_responses');
const outcomes = new Counter('fs_outcomes');
const dropT0 = new Gauge('fs_drop_t0_ms');

export const options = {
    scenarios: {
        drop: {
            executor: 'per-vu-iterations',
            vus: participants.length,
            iterations: 1,
            // Sessions end on their own; this only stops a stuck run.
            maxDuration: `${Math.ceil((DROP_LEAD_MS + LONGEST_SESSION_MS) / 1000) + 120}s`,
            gracefulStop: '30s',
        },
    },
    summaryTrendStats: ['min', 'med', 'avg', 'p(90)', 'p(95)', 'p(99)', 'max'],
    setupTimeout: '60s',
};

export function setup() {
    const t0 = Date.now() + DROP_LEAD_MS;
    dropT0.add(t0);
    return { t0 };
}

// mulberry32: small seeded PRNG, so a participant's choices depend only on its plan seed and the
// answers it receives.
function prng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function between(rand, range) {
    return range[0] + Math.floor(rand() * (range[1] - range[0] + 1));
}

function sleepUntil(epochMs) {
    const wait = epochMs - Date.now();
    if (wait > 0) {
        sleep(wait / 1000);
    }
}

function errorCode(res) {
    try {
        return (res.json() || {}).code || '';
    } catch (e) {
        return '';
    }
}

function send(p, method, url, body, endpoint, authenticated, extraHeaders) {
    if (p.latencyMs > 0) {
        sleep(p.latencyMs / 1000);
    }
    const headers = Object.assign({ 'Content-Type': 'application/json' }, extraHeaders || {});
    if (authenticated) {
        headers.Authorization = `Basic ${encoding.b64encode(`${p.username}:${PASSWORD}`)}`;
    }
    const res = http.request(method, url, body, {
        headers,
        timeout: '10s',
        tags: { endpoint, role: p.role },
        responseCallback: http.expectedStatuses({ min: 200, max: 499 }),
    });
    responses.add(1, { endpoint, role: p.role, status: String(res.status), code: res.status >= 400 ? errorCode(res) : '' });
    return res;
}

function availableSeats(p) {
    const res = send(p, 'GET', `${BASE_URL}/showtimes/${SHOWTIME_ID}/seats`, null, 'seat_map', false);
    if (res.status !== 200) {
        return null;
    }
    return res.json().seats.filter((s) => s.status === 'AVAILABLE').map((s) => s.seatId);
}

// Returns a hold id, or null when the session ends without one.
function obtainHold(p, rand, deadline) {
    while (Date.now() < deadline) {
        const seats = availableSeats(p);
        if (seats === null || seats.length === 0) {
            sleep(between(rand, p.refreshMs) / 1000);
            continue;
        }
        sleep(between(rand, p.thinkMs) / 1000);
        const seatId = seats[Math.floor(rand() * seats.length)];
        const res = send(p, 'POST', `${BASE_URL}/showtimes/${SHOWTIME_ID}/holds`,
            JSON.stringify({ seatIds: [seatId] }), 'hold', true);
        if (res.status === 201) {
            return res.json().holdId;
        }
        const code = errorCode(res);
        if (code !== 'SEATS_UNAVAILABLE' && code !== 'SEATS_BUSY') {
            outcomes.add(1, { role: p.role, outcome: `hold_error_${code || res.status}` });
            return null;
        }
        sleep(between(rand, p.retryMs) / 1000);
    }
    return null;
}

// Pays with each planned outcome in turn until one succeeds or the plan is exhausted.
function pay(p, holdId) {
    for (let i = 0; i < p.payments.length; i++) {
        const res = send(p, 'POST', `${BASE_URL}/holds/${holdId}/payment`,
            JSON.stringify({ scenario: p.payments[i] }), 'pay', true,
            { 'Idempotency-Key': `${RUN_ID}-${p.ordinal}-${i + 1}` });
        if (res.status === 201) {
            return 'booked';
        }
        if (res.status === 202) {
            return pollUnknown(p, res.json().paymentId);
        }
        if (res.status !== 402) {
            return `pay_error_${errorCode(res) || res.status}`;
        }
    }
    return 'declined';
}

function pollUnknown(p, paymentId) {
    for (let i = 0; i < 5; i++) {
        sleep(2);
        const res = send(p, 'GET', `${BASE_URL}/payments/${paymentId}`, null, 'payment_status', true);
        if (res.status !== 200) {
            continue;
        }
        const status = res.json().status;
        if (status === 'SUCCEEDED') {
            return 'booked';
        }
        if (status !== 'UNKNOWN' && status !== 'PENDING') {
            return `payment_${status.toLowerCase()}`;
        }
    }
    return 'payment_unresolved';
}

export default function (data) {
    const p = participants[__VU - 1];
    const rand = prng(p.rngSeed);
    const start = data.t0 + p.startOffsetMs;
    sleepUntil(start);

    const holdId = obtainHold(p, rand, start + p.sessionMs);
    if (holdId === null) {
        outcomes.add(1, { role: p.role, outcome: 'no_hold' });
        return;
    }
    if (p.payments.length === 0) {
        outcomes.add(1, { role: p.role, outcome: 'held_without_paying' });
        return;
    }
    sleep(between(rand, p.payThinkMs) / 1000);
    outcomes.add(1, { role: p.role, outcome: pay(p, holdId) });
}
