// k6 client for FairShot: the same plan as the FCFS client, through the protected-sale API. Join the
// queue, poll one's own entry, then use the one turn it gives: an admission (browse, hold one
// AVAILABLE seat) or an exclusive offer (accept that seat). Then pay, exactly as under FCFS.
//
// setup() protects the showtime through the admin API, opening the queue at t0. Additional
// environment: ADMIN_USERNAME, OPENING_WINDOW_SECONDS.

import http from 'k6/http';
import {
    authorization, availableSeats, BASE_URL, between, chooseDropTime, errorCode, firstParticipant, pause, runSession, send,
    SHOWTIME_ID,
} from './common.js';

export { options } from './common.js';

const SHOWTIME = `${BASE_URL}/showtimes/${SHOWTIME_ID}`;
// Expected while competing; the participant tries again after its retry time.
const RETRY = ['SEATS_UNAVAILABLE', 'SEATS_BUSY', 'QUEUE_NOT_OPEN'];

export function setup() {
    const t0 = chooseDropTime();
    const json = { 'Content-Type': 'application/json' };
    const queue = http.post(`${BASE_URL}/admin/showtimes/${SHOWTIME_ID}/admission-queue`,
        JSON.stringify({
            opensAt: new Date(t0).toISOString(),
            openingWindowSeconds: Number(__ENV.OPENING_WINDOW_SECONDS),
        }),
        { headers: Object.assign({ Authorization: authorization(__ENV.ADMIN_USERNAME) }, json), tags: { endpoint: 'setup' } });
    if (queue.status !== 201) {
        throw new Error(`cannot protect the showtime: ${queue.status} ${queue.body}`);
    }
    // The server itself must refuse a direct hold; otherwise the run would not measure FairShot.
    const seatId = http.get(`${SHOWTIME}/seats`, { tags: { endpoint: 'setup' } }).json().seats[0].seatId;
    const direct = http.post(`${SHOWTIME}/holds`, JSON.stringify({ seatIds: [seatId] }), {
        headers: Object.assign({ Authorization: authorization(firstParticipant().username) }, json),
        tags: { endpoint: 'setup' },
        responseCallback: http.expectedStatuses(403),
    });
    if (direct.status !== 403 || errorCode(direct) !== 'ADMISSION_REQUIRED') {
        throw new Error(`a hold without an admission was not refused: ${direct.status} ${direct.body}`);
    }
    return { t0 };
}

function join(p, rand, deadline) {
    while (Date.now() < deadline) {
        const res = send(p, 'POST', `${SHOWTIME}/queue`, null, 'join', true);
        if (res.status === 201 || res.status === 200) {
            return null;
        }
        const code = errorCode(res);
        if (!RETRY.includes(code)) {
            return `join_error_${code || res.status}`;
        }
        pause(between(rand, p.retryMs));
    }
    return 'no_hold';
}

// Holds a random AVAILABLE seat with the admission. Returns null to look at the entry again.
function useAdmission(p, rand, deadline, admissionId) {
    while (Date.now() < deadline) {
        const seats = availableSeats(p);
        if (seats === null || seats.length === 0) {
            return null;
        }
        pause(between(rand, p.thinkMs));
        const seatId = seats[Math.floor(rand() * seats.length)];
        const res = send(p, 'POST', `${SHOWTIME}/holds`, JSON.stringify({ seatIds: [seatId], admissionId }), 'hold', true);
        if (res.status === 201) {
            return { holdId: res.json().holdId };
        }
        const code = errorCode(res);
        if (code === 'ADMISSION_EXPIRED') {
            return null;
        }
        if (!RETRY.includes(code)) {
            return { outcome: `hold_error_${code || res.status}` };
        }
        pause(between(rand, p.retryMs));
    }
    return null;
}

// Accepts the one seat offered to this entry. Returns null when there is no live offer.
function useOffer(p, rand, deadline) {
    if (send(p, 'GET', `${SHOWTIME}/offer`, null, 'offer_status', true).status !== 200) {
        return null;
    }
    pause(between(rand, p.thinkMs));
    while (Date.now() < deadline) {
        const res = send(p, 'POST', `${SHOWTIME}/offer`, null, 'accept_offer', true);
        if (res.status === 201) {
            return { holdId: res.json().holdId };
        }
        const code = errorCode(res);
        if (code === 'OFFER_EXPIRED' || res.status === 404) {
            return null;
        }
        if (!RETRY.includes(code)) {
            return { outcome: `offer_error_${code || res.status}` };
        }
        pause(between(rand, p.retryMs));
    }
    return null;
}

function obtainHold(p, rand, deadline) {
    const refused = join(p, rand, deadline);
    if (refused) {
        return { outcome: refused };
    }
    while (Date.now() < deadline) {
        const res = send(p, 'GET', `${SHOWTIME}/queue/me`, null, 'queue_status', true);
        const entry = res.status === 200 ? res.json() : { status: 'UNREADABLE' };
        let result = null;
        if (entry.status === 'FORFEITED') {
            return { outcome: 'turn_forfeited' };
        }
        if (entry.status === 'CLOSED' || entry.status === 'CONSUMED') {
            return { outcome: `entry_${entry.status.toLowerCase()}` };
        }
        if (entry.status === 'ADMITTED' && entry.admission) {
            result = useAdmission(p, rand, deadline, entry.admission.admissionId);
        }
        // An admitted entry can be offered a released seat when no AVAILABLE seat is left (D24).
        if (!result && (entry.status === 'OFFERED' || entry.status === 'ADMITTED')) {
            result = useOffer(p, rand, deadline);
        }
        if (result) {
            return result;
        }
        pause(between(rand, p.refreshMs));
    }
    return { outcome: 'no_hold' };
}

export default function (data) {
    runSession(data.t0, obtainHold);
}
