-- Every booked seat. from_released: another hold held this seat before the booking's own hold,
-- so the seat came from released inventory rather than the initial inventory. A seat that a setup
-- cohort failed to claim was never held, so it counts as initial inventory. claimed_from is the seat's
-- state when the booking's hold took it, and previous_user_id the last other customer who held it.
SELECT b.id AS booking_id, b.customer_id AS user_id, b.hold_id, bs.seat_id,
       extract(epoch FROM b.created_at) * 1000 AS created_ms,
       p.user_id IS NOT NULL AS from_released,
       own.old_status AS claimed_from, p.user_id AS previous_user_id
FROM booking b
JOIN booking_seat bs ON bs.booking_id = b.id
LEFT JOIN LATERAL (SELECT e.id, e.old_status FROM bench.seat_event e
                   WHERE e.hold_id = b.hold_id AND e.seat_id = bs.seat_id AND e.new_status = 'HELD'
                   ORDER BY e.id LIMIT 1) own ON true
LEFT JOIN LATERAL (SELECT h.customer_id AS user_id FROM bench.seat_event e JOIN seat_hold h ON h.id = e.hold_id
                   WHERE e.showtime_id = bs.showtime_id AND e.seat_id = bs.seat_id AND e.new_status = 'HELD'
                     AND e.hold_id <> b.hold_id AND e.id < own.id
                   ORDER BY e.id DESC LIMIT 1) p ON true
ORDER BY b.created_at, b.id
