-- Every hold of the run. Times are epoch milliseconds.
SELECT h.id AS hold_id, h.customer_id AS user_id, h.status,
       extract(epoch FROM h.created_at) * 1000 AS created_ms,
       extract(epoch FROM h.expires_at) * 1000 AS expires_ms
FROM seat_hold h
ORDER BY h.created_at, h.id
