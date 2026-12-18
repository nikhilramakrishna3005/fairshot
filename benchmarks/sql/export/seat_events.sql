-- Seat ownership changes recorded by the bench trigger. recorded_ms is database wall-clock time.
SELECT id, seat_id, old_status, new_status, coalesce(hold_id::text, '') AS hold_id,
       coalesce(booking_id::text, '') AS booking_id, offer_entry_id, extract(epoch FROM recorded_at) * 1000 AS recorded_ms
FROM bench.seat_event
ORDER BY id
