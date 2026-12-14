-- Protected sales (docs/fairness-model.md §4-§5). Owned by the admission package.
--
-- A showtime with an admission_queue row is protected: holds on it need an admission. Showtimes
-- without one keep first-come-first-served behavior. Timestamps have no defaults; the application
-- sets them from the injected UTC Clock.

CREATE TABLE admission_queue (
    id               bigint      GENERATED ALWAYS AS IDENTITY CONSTRAINT admission_queue_pk PRIMARY KEY,
    showtime_id      bigint      NOT NULL CONSTRAINT admission_queue_showtime_fk REFERENCES showtime (id),
    opens_at         timestamptz NOT NULL,
    -- Entries that join before this instant are ranked by the randomized draw.
    window_closes_at timestamptz NOT NULL,
    status           text        NOT NULL,
    drawn_at         timestamptz,
    created_at       timestamptz NOT NULL,
    -- One protected queue per showtime (D1).
    CONSTRAINT admission_queue_showtime_uk UNIQUE (showtime_id),
    -- Target of queue_entry's composite foreign key.
    CONSTRAINT admission_queue_id_showtime_uk UNIQUE (id, showtime_id),
    CONSTRAINT admission_queue_status_ck CHECK (status IN ('OPEN', 'DRAWN')),
    CONSTRAINT admission_queue_window_ck CHECK (window_closes_at > opens_at),
    -- The draw happens once, after the opening window has closed.
    CONSTRAINT admission_queue_drawn_ck CHECK (
        (status = 'OPEN' AND drawn_at IS NULL)
        OR (status = 'DRAWN' AND drawn_at IS NOT NULL AND drawn_at >= window_closes_at)
    )
);

-- Breaks ties between entries that join at the same clock instant. A sequence value is not a
-- timestamp: the arrival order itself comes from joined_at, which the application sets.
CREATE SEQUENCE queue_entry_arrival_seq;

CREATE TABLE queue_entry (
    id                   bigint      GENERATED ALWAYS AS IDENTITY CONSTRAINT queue_entry_pk PRIMARY KEY,
    queue_id             bigint      NOT NULL,
    showtime_id          bigint      NOT NULL,
    customer_id          bigint      NOT NULL CONSTRAINT queue_entry_customer_fk REFERENCES app_user (id),
    joined_at            timestamptz NOT NULL,
    arrival_seq          bigint      NOT NULL DEFAULT nextval('queue_entry_arrival_seq'),
    band                 text        NOT NULL,
    -- NULL until the draw ranks the entry.
    rank                 integer,
    status               text        NOT NULL,
    -- Unpredictable, server-issued; distinct from id so an entry id reveals nothing about it.
    admission_id         uuid,
    admitted_at          timestamptz,
    admission_expires_at timestamptz,
    consumed_at          timestamptz,
    -- The entry's showtime is its queue's showtime.
    CONSTRAINT queue_entry_queue_fk FOREIGN KEY (queue_id, showtime_id) REFERENCES admission_queue (id, showtime_id),
    -- One entry per customer per queue, ever (D2, D27).
    CONSTRAINT queue_entry_customer_uk UNIQUE (queue_id, customer_id),
    CONSTRAINT queue_entry_rank_uk UNIQUE (queue_id, rank),
    CONSTRAINT queue_entry_admission_uk UNIQUE (admission_id),
    -- Target of seat_hold's composite foreign key (V15).
    CONSTRAINT queue_entry_id_customer_showtime_uk UNIQUE (id, customer_id, showtime_id),
    CONSTRAINT queue_entry_band_ck CHECK (band IN ('OPENING', 'LATE')),
    CONSTRAINT queue_entry_rank_ck CHECK (rank IS NULL OR rank > 0),
    CONSTRAINT queue_entry_status_ck CHECK (status IN ('WAITING', 'ADMITTED', 'CONSUMED', 'FORFEITED')),
    -- Row shape matches status. Only a ranked entry can be admitted; an admission is used at most
    -- once (CONSUMED) or lapses (FORFEITED), and neither state can return to WAITING.
    CONSTRAINT queue_entry_shape_ck CHECK (
        (status = 'WAITING' AND admission_id IS NULL AND admitted_at IS NULL
            AND admission_expires_at IS NULL AND consumed_at IS NULL)
        OR (status IN ('ADMITTED', 'FORFEITED') AND rank IS NOT NULL AND admission_id IS NOT NULL
            AND admitted_at IS NOT NULL AND admission_expires_at IS NOT NULL AND consumed_at IS NULL)
        OR (status = 'CONSUMED' AND rank IS NOT NULL AND admission_id IS NOT NULL AND admitted_at IS NOT NULL
            AND admission_expires_at IS NOT NULL AND consumed_at IS NOT NULL)
    ),
    CONSTRAINT queue_entry_admission_expiry_ck CHECK (admission_expires_at > admitted_at),
    CONSTRAINT queue_entry_consumed_ck CHECK (consumed_at IS NULL OR consumed_at < admission_expires_at)
);

CREATE INDEX queue_entry_waiting_idx ON queue_entry (queue_id, rank) WHERE status = 'WAITING';
CREATE INDEX queue_entry_admitted_idx ON queue_entry (queue_id) WHERE status = 'ADMITTED';
