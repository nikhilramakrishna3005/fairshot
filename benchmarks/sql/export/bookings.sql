-- Every booked seat. from_released: another hold held this seat before the booking's own hold,
-- so the seat came from released inventory rather than the initial inventory.
SELECT b.id AS booking_id, b.customer_id AS user_id, b.hold_id, bs.seat_id,
       extract(epoch FROM b.created_at) * 1000 AS created_ms,
       EXISTS (
           SELECT 1 FROM bench.seat_event e
           WHERE e.showtime_id = bs.showtime_id AND e.seat_id = bs.seat_id AND e.new_status = 'HELD'
             AND e.hold_id <> b.hold_id
             AND e.id < (SELECT min(e2.id) FROM bench.seat_event e2
                         WHERE e2.hold_id = b.hold_id AND e2.seat_id = bs.seat_id AND e2.new_status = 'HELD')
       ) AS from_released
FROM booking b
JOIN booking_seat bs ON bs.booking_id = b.id
ORDER BY b.created_at, b.id
