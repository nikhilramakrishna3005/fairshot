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
    IF to_regclass('bench.seat_event') IS NULL OR to_regclass('bench.synthetic_account') IS NULL THEN
        RAISE EXCEPTION 'FAIRSHOT_GUARD: bench schema missing; run benchmarks/bench-env.sh up first';
    END IF;
END
$$;

CREATE TEMP VIEW ledger AS
SELECT idempotency_key, status FROM simulated_provider_charge;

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
WHERE s.status = 'OFFERED' AND e.status NOT IN ('OFFERED', 'ADMITTED');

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
