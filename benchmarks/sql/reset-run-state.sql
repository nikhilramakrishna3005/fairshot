-- Clears everything a benchmark run creates (holds, queue entries, payments, bookings, events,
-- ledger, seat instrumentation) so the next run starts from the seeded state. Protected-sale
-- configuration (admission_queue) is kept. Seeded accounts, inventory and
-- workload labels are kept. Runs only after guard.sql, and only if the bench schema marker names
-- this database.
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
DELETE FROM simulated_provider_charge;
TRUNCATE bench.seat_event;
COMMIT;
