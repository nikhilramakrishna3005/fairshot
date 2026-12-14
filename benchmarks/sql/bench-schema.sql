-- Benchmark-only schema "bench", installed by benchmarks/bench-env.sh after guard.sql. It is not a
-- Flyway migration and exists only in benchmark databases. The application never reads it:
-- workload labels (human, sniper bot, hoarder) live here, so nothing in the application can know
-- which accounts the simulator treats as bots. Idempotent.

CREATE SCHEMA IF NOT EXISTS bench;
COMMENT ON SCHEMA bench IS 'FairShot benchmark tooling only. Never referenced by application code.';

-- Marker checked by destructive scripts in addition to the database-name guard.
CREATE TABLE IF NOT EXISTS bench.environment (
    singleton     boolean     PRIMARY KEY DEFAULT true CHECK (singleton),
    database_name text        NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO bench.environment (database_name) VALUES (current_database()) ON CONFLICT DO NOTHING;

-- The parameters the database was seeded with. Re-seeding with different parameters is refused.
CREATE TABLE IF NOT EXISTS bench.seed_config (
    singleton          boolean      PRIMARY KEY DEFAULT true CHECK (singleton),
    seed               text         NOT NULL,
    seat_count         integer      NOT NULL CHECK (seat_count > 0),
    seats_per_row      integer      NOT NULL CHECK (seats_per_row BETWEEN 1 AND 100),
    customer_count     integer      NOT NULL CHECK (customer_count > 0),
    sniper_count       integer      NOT NULL CHECK (sniper_count >= 0),
    hoarder_count      integer      NOT NULL CHECK (hoarder_count >= 0),
    human_latencies_ms integer[]    NOT NULL CHECK (cardinality(human_latencies_ms) > 0),
    sniper_latency_ms  integer      NOT NULL CHECK (sniper_latency_ms >= 0),
    showtime_starts_at timestamptz  NOT NULL,
    seat_price         numeric(10, 2) NOT NULL CHECK (seat_price > 0),
    CHECK (sniper_count + hoarder_count <= customer_count)
);

-- Workload label and simulated client-side delay of each synthetic account. Usernames
-- (bench.uNNNN) and display names carry no label.
CREATE TABLE IF NOT EXISTS bench.synthetic_account (
    ordinal        integer PRIMARY KEY CHECK (ordinal > 0),
    user_id        bigint  NOT NULL UNIQUE REFERENCES public.app_user (id),
    username       text    NOT NULL UNIQUE,
    workload_class text    NOT NULL CHECK (workload_class IN ('HUMAN', 'SNIPER_BOT', 'HOARDER')),
    latency_ms     integer NOT NULL CHECK (latency_ms >= 0)
);

-- Instrumentation: every change of a show_seat row's ownership, so the invariant checker can count
-- the seats each hold took even after the hold was released or expired (show_seat keeps only the
-- current owner). Installed identically for every benchmark policy. recorded_at is wall-clock
-- time for analysis only; no decision is made from it.
CREATE TABLE IF NOT EXISTS bench.seat_event (
    id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    showtime_id bigint      NOT NULL,
    seat_id     bigint      NOT NULL,
    old_status  text        NOT NULL,
    new_status  text        NOT NULL,
    hold_id     uuid,
    booking_id  uuid,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS seat_event_hold_idx ON bench.seat_event (hold_id) WHERE hold_id IS NOT NULL;

CREATE OR REPLACE FUNCTION bench.record_seat_event() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO bench.seat_event (showtime_id, seat_id, old_status, new_status, hold_id, booking_id)
    VALUES (NEW.showtime_id, NEW.seat_id, OLD.status, NEW.status, NEW.hold_id, NEW.booking_id);
    RETURN NULL;
END
$$;

CREATE OR REPLACE TRIGGER bench_record_seat_event
    AFTER UPDATE OF status, hold_id, booking_id ON public.show_seat
    FOR EACH ROW
    WHEN (OLD.status IS DISTINCT FROM NEW.status
          OR OLD.hold_id IS DISTINCT FROM NEW.hold_id
          OR OLD.booking_id IS DISTINCT FROM NEW.booking_id)
    EXECUTE FUNCTION bench.record_seat_event();
