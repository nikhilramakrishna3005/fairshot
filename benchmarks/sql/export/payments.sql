-- Every payment attempt with its provider ledger status.
SELECT pa.id AS payment_id, pa.hold_id, h.customer_id AS user_id, pa.scenario, pa.status,
       coalesce(pa.failure_reason, '') AS failure_reason, coalesce(c.status, '') AS ledger_status,
       extract(epoch FROM pa.created_at) * 1000 AS created_ms,
       extract(epoch FROM pa.updated_at) * 1000 AS updated_ms
FROM payment_attempt pa
JOIN seat_hold h ON h.id = pa.hold_id
LEFT JOIN simulated_provider_charge c ON c.idempotency_key = pa.idempotency_key
ORDER BY pa.created_at, pa.id
