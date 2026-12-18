-- Every queue entry in arrival order (empty for FCFS runs), with when its turn came. Admission IDs are
-- not exported. Times are epoch milliseconds; offers have no stored start time, so the event is used.
SELECT e.id AS entry_id, e.customer_id AS user_id, e.band, e.rank, e.status,
       extract(epoch FROM e.joined_at) * 1000 AS joined_ms,
       extract(epoch FROM e.admitted_at) * 1000 AS admitted_ms,
       (SELECT extract(epoch FROM min(v.recorded_at)) * 1000 FROM bench.seat_event v
        WHERE v.offer_entry_id = e.id AND v.new_status = 'OFFERED') AS offered_ms,
       extract(epoch FROM e.consumed_at) * 1000 AS consumed_ms,
       extract(epoch FROM q.drawn_at) * 1000 AS drawn_ms,
       extract(epoch FROM q.opens_at) * 1000 AS opens_ms
FROM queue_entry e
JOIN admission_queue q ON q.id = e.queue_id
ORDER BY e.id
