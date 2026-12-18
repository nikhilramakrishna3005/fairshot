-- Correctness invariant checker for benchmark databases. Run through
-- benchmarks/check-invariants.sh (after guard.sql). Read-only: it creates session-local temporary
-- views and changes no table.
--
-- Two separate outcomes:
--   * invariant_violation: a correctness failure. Any row fails the check (psql exits nonzero
--     with FAIRSHOT_INVARIANT_VIOLATION).
--   * unresolved_payment: PENDING or UNKNOWN attempts. Reported with their provider ledger status,
--     never counted as declined and never treated as a violation (scheduled reconciliation is
--     deferred; docs/fairness-model.md §8).

DO $$
BEGIN
    IF to_regclass('bench.seat_event') IS NULL OR to_regclass('bench.synthetic_account') IS NULL
            OR to_regclass('bench.queue_event') IS NULL OR to_regclass('bench.run_config') IS NULL THEN
        RAISE EXCEPTION 'FAIRSHOT_GUARD: bench schema missing; run benchmarks/bench-env.sh up first';
    END IF;
END
$$;

CREATE TEMP VIEW ledger AS
SELECT idempotency_key, status FROM simulated_provider_charge;

-- Every time a seat became HELD by a new hold, with what it was immediately before. The checks on
-- protected sales below read the whole run's history, not only its final state.
CREATE TEMP VIEW claim AS
SELECT e.seq, e.showtime_id, e.seat_id, e.old_status, e.old_hold_id, e.old_offer_entry_id, e.old_offer_expires_at,
       h.id AS hold_id, h.created_at AS held_at, h.queue_entry_id
FROM bench.seat_event e
JOIN seat_hold h ON h.id = e.hold_id
WHERE e.new_status = 'HELD' AND e.old_hold_id IS DISTINCT FROM e.hold_id;

-- Admissions outstanding and seats AVAILABLE after each committed transaction of a protected sale.
CREATE TEMP VIEW admission_capacity AS
WITH change AS (
    SELECT showtime_id, tx, seq,
           (new_status = 'ADMITTED')::int - (coalesce(old_status, '') = 'ADMITTED')::int AS admitted, 0 AS available
    FROM bench.queue_event
    UNION ALL
    SELECT showtime_id, tx, seq, 0, (new_status = 'AVAILABLE')::int - (old_status = 'AVAILABLE')::int
    FROM bench.seat_event
), per_tx AS (
    SELECT c.showtime_id, c.tx, max(c.seq) AS seq, sum(c.admitted) AS admitted, sum(c.available) AS available
    FROM change c JOIN admission_queue q ON q.showtime_id = c.showtime_id
    WHERE c.admitted <> 0 OR c.available <> 0
    GROUP BY c.showtime_id, c.tx
)
SELECT p.showtime_id, p.tx, p.seq,
       sum(p.admitted) OVER w AS outstanding,
       (SELECT count(*) FROM show_seat s WHERE s.showtime_id = p.showtime_id) + sum(p.available) OVER w AS available
FROM per_tx p
WINDOW w AS (PARTITION BY p.showtime_id ORDER BY p.seq);

-- The transaction in which each entry got its turn (an admission or an offer).
CREATE TEMP VIEW first_turn AS
SELECT DISTINCT ON (e.id) e.id AS entry_id, e.queue_id, e.rank, v.tx, v.seq
FROM bench.queue_event v JOIN queue_entry e ON e.id = v.entry_id
WHERE v.new_status IN ('ADMITTED', 'OFFERED')
ORDER BY e.id, v.seq;

CREATE TEMP VIEW invariant_violation AS
-- No seat is sold twice. booking_seat_showtime_seat_uk prevents it; checked independently.
SELECT 'DOUBLE_BOOKED_SEAT'::text AS invariant,
       format('showtime %s seat %s appears in %s bookings', showtime_id, seat_id, count(*)) AS detail
FROM booking_seat
GROUP BY showtime_id, seat_id
HAVING count(*) > 1

-- Booked seats, bookings and converted holds agree.
UNION ALL
SELECT 'BOOKED_SEAT_WITHOUT_BOOKING_SEAT',
       format('showtime %s seat %s is BOOKED by %s but has no matching booking_seat', ss.showtime_id, ss.seat_id, ss.booking_id)
FROM show_seat ss
WHERE ss.status = 'BOOKED'
  AND NOT EXISTS (SELECT 1 FROM booking_seat bs
                  WHERE bs.showtime_id = ss.showtime_id AND bs.seat_id = ss.seat_id AND bs.booking_id = ss.booking_id)
UNION ALL
SELECT 'BOOKING_SEAT_NOT_BOOKED',
       format('booking %s lists showtime %s seat %s, which is %s (booking %s)',
              bs.booking_id, bs.showtime_id, bs.seat_id, ss.status, coalesce(ss.booking_id::text, 'none'))
FROM booking_seat bs
JOIN show_seat ss ON ss.showtime_id = bs.showtime_id AND ss.seat_id = bs.seat_id
WHERE ss.status <> 'BOOKED' OR ss.booking_id IS DISTINCT FROM bs.booking_id
UNION ALL
SELECT 'BOOKING_WITHOUT_SEATS', format('booking %s has no booking_seat rows', b.id)
FROM booking b
WHERE NOT EXISTS (SELECT 1 FROM booking_seat bs WHERE bs.booking_id = b.id)
UNION ALL
SELECT 'BOOKING_TOTAL_MISMATCH', format('booking %s total %s, seats sum to %s', b.id, b.total_amount, t.seat_total)
FROM booking b
JOIN (SELECT bs.booking_id, sum(ss.price) AS seat_total
      FROM booking_seat bs
      JOIN show_seat ss ON ss.showtime_id = bs.showtime_id AND ss.seat_id = bs.seat_id
      GROUP BY bs.booking_id) t ON t.booking_id = b.id
WHERE t.seat_total <> b.total_amount
UNION ALL
SELECT 'BOOKING_HOLD_NOT_CONVERTED', format('booking %s belongs to hold %s, which is %s', b.id, h.id, h.status)
FROM booking b
JOIN seat_hold h ON h.id = b.hold_id
WHERE h.status <> 'CONVERTED'
UNION ALL
SELECT 'CONVERTED_HOLD_WITHOUT_BOOKING', format('hold %s is CONVERTED but has no booking', h.id)
FROM seat_hold h
WHERE h.status = 'CONVERTED'
  AND NOT EXISTS (SELECT 1 FROM booking b WHERE b.hold_id = h.id)
UNION ALL
SELECT 'BOOKING_AFTER_HOLD_EXPIRY',
       format('booking %s created at %s, but hold %s expired at %s', b.id, b.created_at, h.id, h.expires_at)
FROM booking b
JOIN seat_hold h ON h.id = b.hold_id
WHERE b.created_at >= h.expires_at
UNION ALL
SELECT 'BOOKING_PAYMENT_NOT_SUCCEEDED', format('booking %s is paid by attempt %s, which is %s', b.id, pa.id, pa.status)
FROM booking b
JOIN payment_attempt pa ON pa.id = b.payment_attempt_id
WHERE pa.status <> 'SUCCEEDED'

-- At most one capture per logical payment (one hold), counting captures not voided.
UNION ALL
SELECT 'DUPLICATE_CAPTURE',
       format('hold %s has %s captured charges (keys: %s)', pa.hold_id, count(*),
              string_agg(pa.idempotency_key, ', ' ORDER BY pa.idempotency_key))
FROM payment_attempt pa
JOIN ledger l ON l.idempotency_key = pa.idempotency_key
WHERE l.status = 'CAPTURED'
GROUP BY pa.hold_id
HAVING count(*) > 1

-- Every settled attempt agrees with the provider ledger, and every capture is accounted for.
UNION ALL
SELECT 'SUCCEEDED_PAYMENT_WITHOUT_BOOKING', format('attempt %s is SUCCEEDED but has no booking', pa.id)
FROM payment_attempt pa
WHERE pa.status = 'SUCCEEDED'
  AND NOT EXISTS (SELECT 1 FROM booking b WHERE b.payment_attempt_id = pa.id)
UNION ALL
SELECT 'SUCCEEDED_PAYMENT_NOT_CAPTURED',
       format('attempt %s is SUCCEEDED but the ledger says %s', pa.id, coalesce(l.status, 'nothing'))
FROM payment_attempt pa
LEFT JOIN ledger l ON l.idempotency_key = pa.idempotency_key
WHERE pa.status = 'SUCCEEDED' AND l.status IS DISTINCT FROM 'CAPTURED'
UNION ALL
SELECT 'CAPTURE_ON_FAILED_PAYMENT',
       format('attempt %s is %s but its charge is CAPTURED', pa.id, pa.status)
FROM payment_attempt pa
JOIN ledger l ON l.idempotency_key = pa.idempotency_key
WHERE l.status = 'CAPTURED' AND pa.status IN ('DECLINED', 'VOIDED')
UNION ALL
SELECT 'VOID_NOT_CONFIRMED',
       format('attempt %s is VOIDED but the ledger says %s', pa.id, coalesce(l.status, 'nothing'))
FROM payment_attempt pa
LEFT JOIN ledger l ON l.idempotency_key = pa.idempotency_key
WHERE pa.status = 'VOIDED' AND l.status IS DISTINCT FROM 'VOIDED'
UNION ALL
SELECT 'DECLINE_NOT_CONFIRMED',
       format('attempt %s is DECLINED but the ledger says %s', pa.id, coalesce(l.status, 'nothing'))
FROM payment_attempt pa
LEFT JOIN ledger l ON l.idempotency_key = pa.idempotency_key
WHERE pa.status = 'DECLINED' AND l.status IS DISTINCT FROM 'DECLINED'
UNION ALL
SELECT 'CAPTURE_WITHOUT_PAYMENT_ATTEMPT', format('ledger key %s is CAPTURED but no attempt uses it', l.idempotency_key)
FROM ledger l
WHERE l.status = 'CAPTURED'
  AND NOT EXISTS (SELECT 1 FROM payment_attempt pa WHERE pa.idempotency_key = l.idempotency_key)

-- Benchmark workloads request exactly one seat per hold (docs/fairness-model.md D25, D30). Seats
-- per hold come from bench.seat_event, because show_seat forgets a hold's seats once it ends.
UNION ALL
SELECT 'BENCHMARK_HOLD_SEAT_COUNT',
       format('hold %s of %s took %s seats; exactly 1 is required', h.id, sa.username, coalesce(n.seats, 0))
FROM seat_hold h
JOIN bench.synthetic_account sa ON sa.user_id = h.customer_id
LEFT JOIN (SELECT hold_id, count(DISTINCT seat_id) AS seats
           FROM bench.seat_event
           WHERE new_status = 'HELD'
           GROUP BY hold_id) n ON n.hold_id = h.id
WHERE coalesce(n.seats, 0) <> 1

-- A released seat has no owner. An offer belongs only to an entry that is allowed to hold one
-- (OFFERED, or ADMITTED with a fallback). Constraints already reject a malformed row; this catches
-- an offer left behind on an entry whose turn is over.
UNION ALL
SELECT 'RELEASED_SEAT_HAS_OWNER',
       format('showtime %s seat %s is RELEASED but still references an owner', showtime_id, seat_id)
FROM show_seat
WHERE status = 'RELEASED'
  AND (hold_id IS NOT NULL OR booking_id IS NOT NULL OR offer_entry_id IS NOT NULL)
UNION ALL
SELECT 'OFFER_ENTRY_NOT_ELIGIBLE',
       format('showtime %s seat %s is offered to entry %s, which is %s', s.showtime_id, s.seat_id, e.id, e.status)
FROM show_seat s
JOIN queue_entry e ON e.id = s.offer_entry_id
WHERE s.status = 'OFFERED' AND e.status NOT IN ('OFFERED', 'ADMITTED')

-- The run used the policy and settings it claims.
UNION ALL
SELECT 'RUN_SETTINGS_MISSING', 'a protected sale exists but bench.run_config is empty, so its limits cannot be checked'
WHERE EXISTS (SELECT 1 FROM admission_queue) AND NOT EXISTS (SELECT 1 FROM bench.run_config)
UNION ALL
SELECT 'POLICY_MISMATCH', format('the run is %s but the database has %s admission queue(s)', c.policy, n.queues)
FROM bench.run_config c CROSS JOIN (SELECT count(*) AS queues FROM admission_queue) n
WHERE (c.policy = 'fcfs') <> (n.queues = 0)
UNION ALL
SELECT 'QUEUE_WINDOW_MISMATCH', format('queue %s is open for %s, not %s s', q.id, q.window_closes_at - q.opens_at, c.opening_window_seconds)
FROM admission_queue q CROSS JOIN bench.run_config c
WHERE q.window_closes_at - q.opens_at <> make_interval(secs => c.opening_window_seconds)
UNION ALL
SELECT 'ADMISSION_TTL_MISMATCH', format('entry %s was admitted for %s, not %s s', e.id, e.admission_expires_at - e.admitted_at, c.admission_ttl_seconds)
FROM queue_entry e CROSS JOIN bench.run_config c
WHERE e.admission_expires_at - e.admitted_at <> make_interval(secs => c.admission_ttl_seconds)

-- Admission capacity (D14, D23), after every transaction of the run.
UNION ALL
SELECT 'ADMISSION_CAPACITY_EXCEEDED',
       format('showtime %s had %s outstanding admissions with %s AVAILABLE seats and a cap of %s (transaction %s)',
              a.showtime_id, a.outstanding, a.available, c.admission_cap, a.tx)
FROM admission_capacity a CROSS JOIN bench.run_config c
WHERE a.outstanding > least(c.admission_cap, a.available)

-- Nobody claims a seat of a protected sale without a turn (D5-D7, section 6.2).
UNION ALL
SELECT 'HOLD_WITHOUT_TURN', format('hold %s on protected showtime %s has no queue entry', h.id, h.showtime_id)
FROM seat_hold h JOIN admission_queue q ON q.showtime_id = h.showtime_id
WHERE h.queue_entry_id IS NULL
UNION ALL
SELECT 'UNAUTHORIZED_DIRECT_CLAIM',
       format('hold %s took seat %s, which was %s; only AVAILABLE or offered seats can be claimed', c.hold_id, c.seat_id, c.old_status)
FROM claim c JOIN admission_queue q ON q.showtime_id = c.showtime_id
WHERE c.old_status NOT IN ('AVAILABLE', 'OFFERED')
UNION ALL
SELECT 'CLAIM_WITHOUT_LIVE_ADMISSION',
       format('hold %s took AVAILABLE seat %s at %s; entry %s was admitted from %s to %s', c.hold_id, c.seat_id, c.held_at,
              e.id, coalesce(e.admitted_at::text, 'never'), coalesce(e.admission_expires_at::text, 'never'))
FROM claim c JOIN queue_entry e ON e.id = c.queue_entry_id
WHERE c.old_status = 'AVAILABLE'
  AND (e.admitted_at IS NULL OR c.held_at < e.admitted_at OR c.held_at >= e.admission_expires_at)

-- Offer exclusivity (D8-D10): only its owner can take an offered seat, and only while it is live; it
-- is not withdrawn early unless the owner used their admission instead (D24).
UNION ALL
SELECT 'OFFER_NOT_EXCLUSIVE',
       format('hold %s of entry %s took seat %s, offered to entry %s until %s, at %s', c.hold_id, c.queue_entry_id, c.seat_id,
              c.old_offer_entry_id, c.old_offer_expires_at, c.held_at)
FROM claim c
WHERE c.old_status = 'OFFERED'
  AND (c.queue_entry_id IS DISTINCT FROM c.old_offer_entry_id OR c.held_at >= c.old_offer_expires_at)
UNION ALL
SELECT 'OFFER_WITHDRAWN_EARLY',
       format('seat %s was offered to entry %s until %s but became %s at %s', e.seat_id, e.old_offer_entry_id,
              e.old_offer_expires_at, e.new_status, e.recorded_at)
FROM bench.seat_event e
WHERE e.old_status = 'OFFERED' AND e.new_status <> 'HELD' AND e.recorded_at < e.old_offer_expires_at
  AND NOT EXISTS (SELECT 1 FROM seat_hold h WHERE h.queue_entry_id = e.old_offer_entry_id)
UNION ALL
SELECT 'OFFER_OF_NEVER_HELD_SEAT', format('seat %s was offered to entry %s before anyone had held it', e.seat_id, e.offer_entry_id)
FROM bench.seat_event e
WHERE e.new_status = 'OFFERED'
  AND NOT EXISTS (SELECT 1 FROM bench.seat_event p
                  WHERE p.showtime_id = e.showtime_id AND p.seat_id = e.seat_id AND p.new_status = 'HELD' AND p.seq < e.seq)

-- One turn per entry, given after the draw and in rank order (D3, D4, D17, D28).
UNION ALL
SELECT 'TURN_AND_HOLD_DISAGREE', format('entry %s is %s and has %s hold(s)', e.id, e.status, count(h.id))
FROM queue_entry e LEFT JOIN seat_hold h ON h.queue_entry_id = e.id
GROUP BY e.id, e.status
HAVING count(h.id) <> (e.status = 'CONSUMED')::int
UNION ALL
SELECT 'TURN_BEFORE_DRAW', format('entry %s became %s at %s; the draw was at %s', v.entry_id, v.new_status, v.recorded_at,
                                  coalesce(q.drawn_at::text, 'never'))
FROM bench.queue_event v JOIN admission_queue q ON q.showtime_id = v.showtime_id
WHERE v.new_status IN ('ADMITTED', 'OFFERED') AND (q.drawn_at IS NULL OR v.recorded_at < q.drawn_at)
UNION ALL
SELECT 'TURN_OUT_OF_RANK_ORDER', format('entry %s (rank %s) got its turn before entry %s (rank %s)', later.entry_id, later.rank,
                                        earlier.id, earlier.rank)
FROM (SELECT f.*, lag(f.rank) OVER (PARTITION BY f.queue_id ORDER BY f.rank) AS previous_rank,
             max(f.tx_seq) OVER (PARTITION BY f.queue_id ORDER BY f.rank ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS latest_before
      FROM (SELECT t.*, max(t.seq) OVER (PARTITION BY t.queue_id, t.tx) AS tx_seq FROM first_turn t) f) later
JOIN queue_entry earlier ON earlier.queue_id = later.queue_id AND earlier.rank = later.rank - 1
WHERE later.previous_rank IS DISTINCT FROM later.rank - 1 OR later.latest_before > later.tx_seq
UNION ALL
SELECT 'RANKS_NOT_CONTIGUOUS', format('queue %s has %s ranked entries with ranks %s to %s', queue_id, count(*), min(rank), max(rank))
FROM queue_entry
WHERE rank IS NOT NULL
GROUP BY queue_id
HAVING min(rank) <> 1 OR max(rank) <> count(*)
UNION ALL
SELECT 'LATE_ENTRY_RANKED_EARLY', format('queue %s ranks a late entry at %s, ahead of an opening entry at %s', queue_id,
                                         min(rank) FILTER (WHERE band = 'LATE'), max(rank) FILTER (WHERE band = 'OPENING'))
FROM queue_entry
GROUP BY queue_id
HAVING min(rank) FILTER (WHERE band = 'LATE') < max(rank) FILTER (WHERE band = 'OPENING');

CREATE TEMP VIEW unresolved_payment AS
SELECT pa.id AS payment_id, pa.hold_id, pa.status AS attempt_status,
       coalesce(l.status, 'NONE') AS ledger_status, pa.amount,
       CASE l.status
           WHEN 'CAPTURED' THEN 'money captured; needs confirmation or void'
           WHEN 'VOIDED' THEN 'provider voided; attempt not yet updated'
           WHEN 'DECLINED' THEN 'provider declined; attempt not yet updated'
           ELSE 'no ledger entry; outcome unknown' END AS meaning
FROM payment_attempt pa
LEFT JOIN ledger l ON l.idempotency_key = pa.idempotency_key
WHERE pa.status IN ('PENDING', 'UNKNOWN');

\echo '=== Summary ==='
SELECT (SELECT count(*) FROM booking) AS bookings,
       (SELECT count(*) FROM booking_seat) AS booked_seats,
       (SELECT count(*) FROM seat_hold) AS holds,
       (SELECT count(*) FROM seat_hold h JOIN bench.synthetic_account sa ON sa.user_id = h.customer_id) AS benchmark_holds,
       (SELECT count(*) FROM payment_attempt) AS payment_attempts,
       (SELECT count(*) FROM ledger WHERE status = 'CAPTURED') AS captured,
       (SELECT count(*) FROM ledger WHERE status = 'VOIDED') AS voided,
       (SELECT count(*) FROM unresolved_payment) AS unresolved_payments,
       (SELECT count(*) FROM invariant_violation) AS invariant_violations;

\echo '=== Invariant violations (any row fails the check) ==='
SELECT invariant, detail FROM invariant_violation ORDER BY invariant, detail;

\echo '=== Unresolved payment outcomes (reported, not violations) ==='
SELECT payment_id, hold_id, attempt_status, ledger_status, amount, meaning
FROM unresolved_payment
ORDER BY payment_id;

SELECT count(*) = 0 AS invariants_hold FROM invariant_violation \gset
\if :invariants_hold
\echo 'RESULT: PASS (no invariant violations)'
\else
\echo 'RESULT: FAIL (invariant violations found)'
DO $$ BEGIN RAISE EXCEPTION 'FAIRSHOT_INVARIANT_VIOLATION'; END $$;
\endif
