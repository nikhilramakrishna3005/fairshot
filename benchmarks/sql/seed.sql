-- Synthetic benchmark data. Run only through benchmarks/seed.sh, after guard.sql and
-- bench-schema.sql. Every value derives from the psql variables below, so the same parameters
-- always produce the same data; nothing reads the clock.
--
-- Variables: seed, seat_count, seats_per_row, customer_count, sniper_count, hoarder_count,
-- human_latencies (comma-separated ms), sniper_latency, starts_at, seat_price, password_hash.
--
-- Idempotent: re-running with the same parameters inserts nothing; different parameters are
-- refused until the benchmark database is reset.

BEGIN;

CREATE TEMP TABLE seed_param ON COMMIT DROP AS
SELECT :'seed'::text                                         AS seed,
       :seat_count::integer                                  AS seat_count,
       :seats_per_row::integer                               AS seats_per_row,
       :customer_count::integer                              AS customer_count,
       :sniper_count::integer                                AS sniper_count,
       :hoarder_count::integer                               AS hoarder_count,
       string_to_array(:'human_latencies', ',')::integer[]   AS human_latencies_ms,
       :sniper_latency::integer                              AS sniper_latency_ms,
       :'starts_at'::timestamptz                             AS showtime_starts_at,
       :'seat_price'::numeric(10, 2)                         AS seat_price;

INSERT INTO bench.seed_config (seed, seat_count, seats_per_row, customer_count, sniper_count, hoarder_count,
                               human_latencies_ms, sniper_latency_ms, showtime_starts_at, seat_price)
SELECT seed, seat_count, seats_per_row, customer_count, sniper_count, hoarder_count,
       human_latencies_ms, sniper_latency_ms, showtime_starts_at, seat_price
FROM seed_param
ON CONFLICT (singleton) DO NOTHING;

SELECT (c.seed, c.seat_count, c.seats_per_row, c.customer_count, c.sniper_count, c.hoarder_count,
        c.human_latencies_ms, c.sniper_latency_ms, c.showtime_starts_at, c.seat_price)
       IS NOT DISTINCT FROM
       (p.seed, p.seat_count, p.seats_per_row, p.customer_count, p.sniper_count, p.hoarder_count,
        p.human_latencies_ms, p.sniper_latency_ms, p.showtime_starts_at, p.seat_price) AS config_matches
FROM bench.seed_config c, seed_param p \gset
\if :config_matches
\else
DO $$ BEGIN
    RAISE EXCEPTION 'FAIRSHOT_SEED: this benchmark database was seeded with different parameters (see bench.seed_config); run benchmarks/bench-env.sh reset --yes first';
END $$;
\endif

-- Venue, movie and the single high-demand showtime. Names are fixed, so lookups find the rows a
-- previous run created.
INSERT INTO language (code, name) VALUES ('en', 'English') ON CONFLICT DO NOTHING;

INSERT INTO movie (title, original_language_code, duration_minutes, certification, release_date)
VALUES ('FairShot Benchmark Premiere', 'en', 120, 'PG-13', DATE '2030-01-01')
ON CONFLICT (title, release_date) DO NOTHING;

INSERT INTO city (name, state_code, time_zone)
VALUES ('Benchmark City', 'ZZ', 'America/Chicago')
ON CONFLICT (name, state_code) DO NOTHING;

INSERT INTO theater (city_id, name, address)
SELECT id, 'FairShot Benchmark Arena', '1 Benchmark Way'
FROM city WHERE name = 'Benchmark City' AND state_code = 'ZZ'
ON CONFLICT (city_id, name) DO NOTHING;

CREATE TEMP TABLE bench_venue ON COMMIT DROP AS
SELECT t.id AS theater_id
FROM theater t JOIN city c ON c.id = t.city_id
WHERE c.name = 'Benchmark City' AND c.state_code = 'ZZ' AND t.name = 'FairShot Benchmark Arena';

INSERT INTO screen (theater_id, name)
SELECT theater_id, 'Arena' FROM bench_venue
ON CONFLICT (theater_id, name) DO NOTHING;

ALTER TABLE bench_venue ADD COLUMN screen_id bigint;
UPDATE bench_venue v SET screen_id = s.id FROM screen s WHERE s.theater_id = v.theater_id AND s.name = 'Arena';

-- Rows of seats_per_row seats: A..Z, then AA..ZZ (seat_row_label_ck allows two letters).
INSERT INTO seat (screen_id, row_label, seat_number, category)
SELECT v.screen_id,
       CASE WHEN g.i / p.seats_per_row < 26 THEN chr(65 + g.i / p.seats_per_row)
            ELSE chr(64 + (g.i / p.seats_per_row) / 26) || chr(65 + (g.i / p.seats_per_row) % 26) END,
       g.i % p.seats_per_row + 1,
       'STANDARD'
FROM seed_param p
CROSS JOIN bench_venue v
CROSS JOIN LATERAL generate_series(0, p.seat_count - 1) AS g (i)
ON CONFLICT (screen_id, row_label, seat_number) DO NOTHING;

INSERT INTO showtime (screen_id, movie_id, language_code, starts_at, ends_at, status, created_at)
SELECT v.screen_id, m.id, 'en', p.showtime_starts_at, p.showtime_starts_at + INTERVAL '135 minutes',
       'SCHEDULED', TIMESTAMPTZ '2026-12-14 00:00:00+00'
FROM seed_param p
CROSS JOIN bench_venue v
JOIN movie m ON m.title = 'FairShot Benchmark Premiere' AND m.release_date = DATE '2030-01-01'
WHERE NOT EXISTS (
    SELECT 1 FROM showtime s WHERE s.screen_id = v.screen_id AND s.starts_at = p.showtime_starts_at
);

INSERT INTO show_seat (showtime_id, seat_id, screen_id, status, price)
SELECT st.id, se.id, se.screen_id, 'AVAILABLE', p.seat_price
FROM seed_param p
CROSS JOIN bench_venue v
JOIN showtime st ON st.screen_id = v.screen_id AND st.starts_at = p.showtime_starts_at
JOIN seat se ON se.screen_id = v.screen_id
ON CONFLICT (showtime_id, seat_id) DO NOTHING;

-- Synthetic customers: bench.u0001 ... with one shared benchmark-only cost-4 hash.
INSERT INTO app_user (username, password_hash, role, display_name, created_at)
SELECT 'bench.u' || lpad(g.i::text, greatest(4, length(p.customer_count::text)), '0'),
       :'password_hash',
       'CUSTOMER',
       'Benchmark user ' || lpad(g.i::text, greatest(4, length(p.customer_count::text)), '0'),
       TIMESTAMPTZ '2026-12-14 00:00:00+00'
FROM seed_param p
CROSS JOIN LATERAL generate_series(1, p.customer_count) AS g (i)
ON CONFLICT (username) DO NOTHING;

-- Workload labels: accounts are ordered by md5(seed, ordinal); the first sniper_count become
-- sniper bots, the next hoarder_count hoarders, the rest humans. Within humans and hoarders, a
-- second md5 order spreads accounts evenly over the human latency buckets. Labels are therefore
-- unrelated to usernames or user ids.
INSERT INTO bench.synthetic_account (ordinal, user_id, username, workload_class, latency_ms)
WITH ranked AS (
    SELECT g.i AS ordinal,
           row_number() OVER (ORDER BY md5(p.seed || ':class:' || g.i), g.i) AS class_rank
    FROM seed_param p
    CROSS JOIN LATERAL generate_series(1, p.customer_count) AS g (i)
), classified AS (
    SELECT r.ordinal,
           CASE WHEN r.class_rank <= p.sniper_count THEN 'SNIPER_BOT'
                WHEN r.class_rank <= p.sniper_count + p.hoarder_count THEN 'HOARDER'
                ELSE 'HUMAN' END AS workload_class
    FROM ranked r CROSS JOIN seed_param p
), bucketed AS (
    SELECT c.ordinal, c.workload_class,
           row_number() OVER (PARTITION BY c.workload_class
                              ORDER BY md5(p.seed || ':latency:' || c.ordinal), c.ordinal) AS bucket_rank
    FROM classified c CROSS JOIN seed_param p
)
SELECT b.ordinal, u.id, u.username, b.workload_class,
       CASE WHEN b.workload_class = 'SNIPER_BOT' THEN p.sniper_latency_ms
            ELSE p.human_latencies_ms[(b.bucket_rank - 1) % cardinality(p.human_latencies_ms) + 1] END
FROM bucketed b
CROSS JOIN seed_param p
JOIN app_user u ON u.username = 'bench.u' || lpad(b.ordinal::text, greatest(4, length(p.customer_count::text)), '0')
ON CONFLICT (ordinal) DO NOTHING;

-- Administrator of the benchmark theater only, so the harness can protect the showtime through the
-- real admin API. Same benchmark-only cost-4 password hash; not a workload participant.
INSERT INTO app_user (username, password_hash, role, display_name, created_at)
VALUES ('bench.admin', :'password_hash', 'THEATER_ADMIN', 'Benchmark administrator', TIMESTAMPTZ '2026-12-14 00:00:00+00')
ON CONFLICT (username) DO NOTHING;
INSERT INTO theater_admin_assignment (user_id, theater_id)
SELECT u.id, v.theater_id FROM app_user u CROSS JOIN bench_venue v WHERE u.username = 'bench.admin'
ON CONFLICT DO NOTHING;

COMMIT;

\echo '--- Benchmark seed summary ---'
SELECT st.id AS showtime_id, st.starts_at, count(ss.seat_id) AS seats, min(ss.price) AS price
FROM bench.seed_config c
JOIN showtime st ON st.starts_at = c.showtime_starts_at
JOIN screen sc ON sc.id = st.screen_id AND sc.name = 'Arena'
JOIN theater t ON t.id = sc.theater_id AND t.name = 'FairShot Benchmark Arena'
JOIN show_seat ss ON ss.showtime_id = st.id
GROUP BY st.id, st.starts_at;

SELECT workload_class, latency_ms, count(*) AS accounts
FROM bench.synthetic_account
GROUP BY workload_class, latency_ms
ORDER BY workload_class, latency_ms;

-- Same parameters must always print the same fingerprint, whatever the surrogate ids are.
SELECT md5(string_agg(username || ':' || workload_class || ':' || latency_ms, ',' ORDER BY ordinal))
           AS accounts_fingerprint,
       (SELECT md5(string_agg(se.row_label || se.seat_number || ':' || se.category || ':' || ss.price, ','
                              ORDER BY se.row_label, se.seat_number))
        FROM show_seat ss
        JOIN seat se ON se.id = ss.seat_id
        JOIN showtime st ON st.id = ss.showtime_id
        JOIN bench.seed_config c ON c.showtime_starts_at = st.starts_at
        JOIN screen sc ON sc.id = st.screen_id AND sc.name = 'Arena'
        JOIN theater t ON t.id = sc.theater_id AND t.name = 'FairShot Benchmark Arena') AS inventory_fingerprint
FROM bench.synthetic_account;
