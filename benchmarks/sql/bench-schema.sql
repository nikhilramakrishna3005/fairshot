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

-- Settings of the current run, written by benchmarks/run-experiment.sh and cleared by the reset. The
-- invariant checker needs the admission cap; the application never reads this.
CREATE TABLE IF NOT EXISTS bench.run_config (
    singleton               boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    policy                  text    NOT NULL CHECK (policy IN ('fcfs', 'fairshot')),
    admission_cap           integer NOT NULL CHECK (admission_cap > 0),
    admission_ttl_seconds   integer NOT NULL CHECK (admission_ttl_seconds > 0),
    opening_window_seconds  integer NOT NULL CHECK (opening_window_seconds > 0)
);

-- The source trees the running images were built from, written by benchmarks/bench-env.sh up. The runner
-- refuses to measure images that do not match the commit it would record.
CREATE TABLE IF NOT EXISTS bench.build (
    singleton     boolean     PRIMARY KEY DEFAULT true CHECK (singleton),
    backend_tree  text        NOT NULL,
    frontend_tree text        NOT NULL,
    built_at      timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Instrumentation: every change of a show_seat row's ownership, so the invariant checker can count
-- the seats each hold took even after the hold was released or expired (show_seat keeps only the
-- current owner). Installed identically for every benchmark policy. recorded_at is wall-clock
-- time for analysis only; no decision is made from it.
--
-- seq orders seat and queue events together. Every change to the number of admissions or AVAILABLE
-- seats of a protected showtime happens under its queue row lock, so seq order is commit order for
-- those changes, and tx groups the changes that became visible together.
CREATE SEQUENCE IF NOT EXISTS bench.event_seq;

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
-- Added in Task 09B; ALTER so that a database created before it is upgraded in place.
ALTER TABLE bench.seat_event
    ADD COLUMN IF NOT EXISTS old_hold_id          uuid,
    ADD COLUMN IF NOT EXISTS offer_entry_id       bigint,
    ADD COLUMN IF NOT EXISTS offer_expires_at     timestamptz,
    ADD COLUMN IF NOT EXISTS old_offer_entry_id   bigint,
    ADD COLUMN IF NOT EXISTS old_offer_expires_at timestamptz,
    ADD COLUMN IF NOT EXISTS tx                   bigint NOT NULL DEFAULT pg_current_xact_id()::text::bigint,
    ADD COLUMN IF NOT EXISTS seq                  bigint NOT NULL DEFAULT nextval('bench.event_seq');
CREATE INDEX IF NOT EXISTS seat_event_hold_idx ON bench.seat_event (hold_id) WHERE hold_id IS NOT NULL;

CREATE OR REPLACE FUNCTION bench.record_seat_event() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO bench.seat_event (showtime_id, seat_id, old_status, new_status, hold_id, booking_id, old_hold_id,
                                  offer_entry_id, offer_expires_at, old_offer_entry_id, old_offer_expires_at)
    VALUES (NEW.showtime_id, NEW.seat_id, OLD.status, NEW.status, NEW.hold_id, NEW.booking_id, OLD.hold_id,
            NEW.offer_entry_id, NEW.offer_expires_at, OLD.offer_entry_id, OLD.offer_expires_at);
    RETURN NULL;
END
$$;

-- The offer columns are included because the allocator can pass an expired offer to the next entry in
-- one UPDATE, which leaves status, hold and booking unchanged.
CREATE OR REPLACE TRIGGER bench_record_seat_event
    AFTER UPDATE ON public.show_seat
    FOR EACH ROW
    WHEN (OLD.status IS DISTINCT FROM NEW.status
          OR OLD.hold_id IS DISTINCT FROM NEW.hold_id
          OR OLD.booking_id IS DISTINCT FROM NEW.booking_id
          OR OLD.offer_entry_id IS DISTINCT FROM NEW.offer_entry_id
          OR OLD.offer_expires_at IS DISTINCT FROM NEW.offer_expires_at)
    EXECUTE FUNCTION bench.record_seat_event();

-- Every status change of a queue entry. FCFS runs have no queue entries, so only FairShot pays for it.
CREATE TABLE IF NOT EXISTS bench.queue_event (
    seq         bigint      PRIMARY KEY DEFAULT nextval('bench.event_seq'),
    tx          bigint      NOT NULL DEFAULT pg_current_xact_id()::text::bigint,
    showtime_id bigint      NOT NULL,
    entry_id    bigint      NOT NULL,
    old_status  text,
    new_status  text        NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE OR REPLACE FUNCTION bench.record_queue_event() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO bench.queue_event (showtime_id, entry_id, old_status, new_status)
    VALUES (NEW.showtime_id, NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status);
    RETURN NULL;
END
$$;

CREATE OR REPLACE TRIGGER bench_record_queue_insert
    AFTER INSERT ON public.queue_entry
    FOR EACH ROW EXECUTE FUNCTION bench.record_queue_event();

CREATE OR REPLACE TRIGGER bench_record_queue_update
    AFTER UPDATE ON public.queue_entry
    FOR EACH ROW
    WHEN (OLD.status IS DISTINCT FROM NEW.status)
    EXECUTE FUNCTION bench.record_queue_event();
