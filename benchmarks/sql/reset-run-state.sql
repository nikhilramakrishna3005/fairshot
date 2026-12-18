-- Clears everything a benchmark run creates: holds, the admission queue with its draw, entries,
-- admissions and offers, payments, bookings, events, ledger, run settings and instrumentation. The
-- next run then starts from the seeded state. The queue itself is removed because a drawn queue
-- cannot be drawn again: entries of a later run would all be ranked by arrival. Seeded accounts,
-- inventory and workload labels are kept. Runs only after guard.sql, and only if the bench schema
-- marker names this database.
DO $$
BEGIN
    IF to_regclass('bench.environment') IS NULL THEN
        RAISE EXCEPTION 'FAIRSHOT_GUARD: bench schema marker missing; this is not an initialized benchmark database';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM bench.environment WHERE database_name = current_database()) THEN
        RAISE EXCEPTION 'FAIRSHOT_GUARD: bench schema marker does not name database "%"', current_database();
    END IF;
END
$$;

BEGIN;
-- The application may be running (allocator, outbox). One lock on every table keeps it out until the
-- reset commits, so nothing can be written between two deletes.
LOCK TABLE show_seat, notification_inbox, outbox_event, booking_seat, booking, payment_attempt, seat_hold,
    queue_entry, admission_queue, simulated_provider_charge IN ACCESS EXCLUSIVE MODE;
UPDATE show_seat
SET status = 'AVAILABLE', hold_id = NULL, hold_expires_at = NULL, booking_id = NULL,
    offer_entry_id = NULL, offer_expires_at = NULL
WHERE status <> 'AVAILABLE' OR offer_entry_id IS NOT NULL;
DELETE FROM notification_inbox;
DELETE FROM outbox_event;
DELETE FROM booking_seat;
DELETE FROM booking;
DELETE FROM payment_attempt;
DELETE FROM seat_hold;
DELETE FROM queue_entry;
DELETE FROM admission_queue;
DELETE FROM simulated_provider_charge;
DELETE FROM bench.run_config;
TRUNCATE bench.seat_event, bench.queue_event;

DO $$
DECLARE
    leftover text;
BEGIN
    SELECT string_agg(name || '=' || n, ', ') INTO leftover FROM (
        SELECT 'seats not AVAILABLE' AS name, count(*) AS n FROM show_seat WHERE status <> 'AVAILABLE'
        UNION ALL SELECT 'seat_hold', count(*) FROM seat_hold
        UNION ALL SELECT 'admission_queue', count(*) FROM admission_queue
        UNION ALL SELECT 'queue_entry', count(*) FROM queue_entry
        UNION ALL SELECT 'payment_attempt', count(*) FROM payment_attempt
        UNION ALL SELECT 'simulated_provider_charge', count(*) FROM simulated_provider_charge
        UNION ALL SELECT 'booking', count(*) FROM booking
        UNION ALL SELECT 'booking_seat', count(*) FROM booking_seat
        UNION ALL SELECT 'outbox_event', count(*) FROM outbox_event
        UNION ALL SELECT 'notification_inbox', count(*) FROM notification_inbox
        UNION ALL SELECT 'seat_event', count(*) FROM bench.seat_event
        UNION ALL SELECT 'queue_event', count(*) FROM bench.queue_event
        UNION ALL SELECT 'run_config', count(*) FROM bench.run_config) state
    WHERE n > 0;
    IF leftover IS NOT NULL THEN
        RAISE EXCEPTION 'FAIRSHOT_RESET: run state is not clean: %', leftover;
    END IF;
END
$$;
COMMIT;
