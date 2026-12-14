-- Synthetic accounts with their workload labels (benchmark tooling only).
SELECT ordinal, user_id, username, workload_class, latency_ms
FROM bench.synthetic_account
ORDER BY ordinal
