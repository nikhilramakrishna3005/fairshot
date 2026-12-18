// Shared by the FCFS and FairShot clients, so both policies get the same timing, seat choice, payment
// behavior and measurements for the same plan. Only obtaining a hold differs; each client passes its
// own function for that to runSession().
//
// One virtual user per plan participant (benchmarks/workload/generate_plan.py). Each VU waits for
// its start time relative to the drop (t0, chosen in setup()), obtains at most one hold, and pays with
// the plan's payment outcomes. Hoarders have none: they hold and leave. Before every request the VU
// waits its client-side delay bucket (latencyMs). That models a slower client; it is not real
// network latency. A participant's role is only a label on metrics: no code branches on it and it
// is never sent to the server.
//
// Environment: PLAN_FILE, BASE_URL (for example http://127.0.0.1:3100/api), SHOWTIME_ID,
// BENCH_PASSWORD, RUN_ID (prefix for idempotency keys), DROP_LEAD_MS (default 5000).

import http from 'k6/http';
import { sleep } from 'k6';
import encoding from 'k6/encoding';
import { SharedArray } from 'k6/data';
import { Counter, Gauge } from 'k6/metrics';

const participants = new SharedArray('participants', () => JSON.parse(open(__ENV.PLAN_FILE)).participants);
export const BASE_URL = __ENV.BASE_URL;
export const SHOWTIME_ID = __ENV.SHOWTIME_ID;
const PASSWORD = __ENV.BENCH_PASSWORD;
const RUN_ID = __ENV.RUN_ID;
const DROP_LEAD_MS = Number(__ENV.DROP_LEAD_MS || 5000);
const LONGEST_SESSION_MS = Math.max(...participants.map((p) => p.startOffsetMs + p.sessionMs));

const responses = new Counter('fs_responses');
// Exactly one per finished participant. A participant without one was cut off.
const outcomes = new Counter('fs_outcomes');
// Milliseconds after t0 at which a participant's client reached a step, tagged with its ordinal.
const journey = new Gauge('fs_journey_ms');
// Largest delay by which k6 woke this participant late: a direct sign of generator saturation.
const timerLag = new Gauge('fs_timer_lag_ms');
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
    // Every request is tagged with its endpoint; url, name and similar tags only enlarge the output.
    systemTags: ['status'],
    summaryTrendStats: ['min', 'med', 'avg', 'p(90)', 'p(95)', 'p(99)', 'max'],
    setupTimeout: '60s',
};

export function chooseDropTime() {
    const t0 = Date.now() + DROP_LEAD_MS;
    dropT0.add(t0);
    return t0;
}

export function authorization(username) {
    return `Basic ${encoding.b64encode(`${username}:${PASSWORD}`)}`;
}

export function firstParticipant() {
    return participants[0];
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

export function between(rand, range) {
    return range[0] + Math.floor(rand() * (range[1] - range[0] + 1));
}

let worstLagMs = 0;

export function pause(ms) {
    if (ms <= 0) {
        return;
    }
    const due = Date.now() + ms;
    sleep(ms / 1000);
    worstLagMs = Math.max(worstLagMs, Date.now() - due);
}

export function errorCode(res) {
    try {
        return (res.json() || {}).code || '';
    } catch (e) {
        return '';
    }
}

export function send(p, method, url, body, endpoint, authenticated, extraHeaders) {
    pause(p.latencyMs);
    const headers = Object.assign({ 'Content-Type': 'application/json' }, extraHeaders || {});
    if (authenticated) {
        headers.Authorization = authorization(p.username);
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

export function availableSeats(p) {
    const res = send(p, 'GET', `${BASE_URL}/showtimes/${SHOWTIME_ID}/seats`, null, 'seat_map', false);
    if (res.status !== 200) {
        return null;
    }
    return res.json().seats.filter((s) => s.status === 'AVAILABLE').map((s) => s.seatId);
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
        pause(2000);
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

function mark(p, t0, step) {
    journey.add(Date.now() - t0, { ordinal: String(p.ordinal), step });
}

// obtainHold(p, rand, deadline) returns { holdId } or { outcome } when the participant ends without one.
export function runSession(t0, obtainHold) {
    const p = participants[__VU - 1];
    const rand = prng(p.rngSeed);
    const start = t0 + p.startOffsetMs;
    pause(start - Date.now());
    mark(p, t0, 'started');

    const outcome = finishSession(p, t0, rand, obtainHold(p, rand, start + p.sessionMs));
    mark(p, t0, 'ended');
    timerLag.add(worstLagMs, { ordinal: String(p.ordinal) });
    outcomes.add(1, { role: p.role, outcome, ordinal: String(p.ordinal) });
}

function finishSession(p, t0, rand, result) {
    if (!result.holdId) {
        return result.outcome;
    }
    mark(p, t0, 'held');
    if (p.payments.length === 0) {
        return 'held_without_paying';
    }
    pause(between(rand, p.payThinkMs));
    return pay(p, result.holdId);
}
