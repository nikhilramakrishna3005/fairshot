-- Protected release and exclusive offers (docs/fairness-model.md §6). V5 is not edited.
-- RELEASED waits for an offer. OFFERED belongs to one queue entry until offer_expires_at.
-- Neither is publicly claimable. A seat returns to AVAILABLE only when the allocator decides
-- that nobody eligible remains.

ALTER TABLE show_seat
    ADD COLUMN offer_entry_id bigint,
    ADD COLUMN offer_expires_at timestamptz;

ALTER TABLE show_seat DROP CONSTRAINT show_seat_status_ck;
ALTER TABLE show_seat ADD CONSTRAINT show_seat_status_ck
    CHECK (status IN ('AVAILABLE', 'HELD', 'BOOKED', 'RELEASED', 'OFFERED'));

ALTER TABLE show_seat DROP CONSTRAINT show_seat_status_shape_ck;
ALTER TABLE show_seat ADD CONSTRAINT show_seat_status_shape_ck CHECK (
    (status = 'AVAILABLE' AND hold_id IS NULL AND hold_expires_at IS NULL AND booking_id IS NULL
        AND offer_entry_id IS NULL AND offer_expires_at IS NULL)
    OR (status = 'HELD' AND hold_id IS NOT NULL AND hold_expires_at IS NOT NULL AND booking_id IS NULL
        AND offer_entry_id IS NULL AND offer_expires_at IS NULL)
    OR (status = 'BOOKED' AND hold_id IS NULL AND hold_expires_at IS NULL AND booking_id IS NOT NULL
        AND offer_entry_id IS NULL AND offer_expires_at IS NULL)
    OR (status = 'RELEASED' AND hold_id IS NULL AND hold_expires_at IS NULL AND booking_id IS NULL
        AND offer_entry_id IS NULL AND offer_expires_at IS NULL)
    OR (status = 'OFFERED' AND hold_id IS NULL AND hold_expires_at IS NULL AND booking_id IS NULL
        AND offer_entry_id IS NOT NULL AND offer_expires_at IS NOT NULL)
);

-- Referenced by show_seat's composite offer foreign key. id is already unique; showtime_id is
-- included so an offer cannot point at another showtime's entry.
ALTER TABLE queue_entry ADD CONSTRAINT queue_entry_id_showtime_uk UNIQUE (id, showtime_id);

ALTER TABLE show_seat
    ADD CONSTRAINT show_seat_offer_fk FOREIGN KEY (offer_entry_id, showtime_id)
        REFERENCES queue_entry (id, showtime_id);

-- One offered seat per entry (D15).
CREATE UNIQUE INDEX show_seat_one_offer_per_entry_uk ON show_seat (offer_entry_id) WHERE status = 'OFFERED';

-- OFFERED: a waiting entry that holds an exclusive offer. CLOSED: left the queue because the
-- showtime was cancelled. CONSUMED no longer requires an admission, because accepting an offer
-- is also the entry's one turn. FORFEITED no longer requires an admission, because an expired
-- offer forfeits a waiting entry that never was admitted.
ALTER TABLE queue_entry DROP CONSTRAINT queue_entry_status_ck;
ALTER TABLE queue_entry ADD CONSTRAINT queue_entry_status_ck
    CHECK (status IN ('WAITING', 'ADMITTED', 'OFFERED', 'CONSUMED', 'FORFEITED', 'CLOSED'));

ALTER TABLE queue_entry DROP CONSTRAINT queue_entry_shape_ck;
ALTER TABLE queue_entry ADD CONSTRAINT queue_entry_shape_ck CHECK (
    (status IN ('WAITING', 'CLOSED') AND admission_id IS NULL AND admitted_at IS NULL
        AND admission_expires_at IS NULL AND consumed_at IS NULL)
    OR (status = 'OFFERED' AND rank IS NOT NULL AND admission_id IS NULL AND admitted_at IS NULL
        AND admission_expires_at IS NULL AND consumed_at IS NULL)
    OR (status = 'ADMITTED' AND rank IS NOT NULL AND admission_id IS NOT NULL AND admitted_at IS NOT NULL
        AND admission_expires_at IS NOT NULL AND consumed_at IS NULL)
    OR (status = 'FORFEITED' AND rank IS NOT NULL AND consumed_at IS NULL AND (
            (admission_id IS NULL AND admitted_at IS NULL AND admission_expires_at IS NULL)
            OR (admission_id IS NOT NULL AND admitted_at IS NOT NULL AND admission_expires_at IS NOT NULL)))
    OR (status = 'CONSUMED' AND rank IS NOT NULL AND consumed_at IS NOT NULL AND (
            (admission_id IS NULL AND admitted_at IS NULL AND admission_expires_at IS NULL)
            OR (admission_id IS NOT NULL AND admitted_at IS NOT NULL AND admission_expires_at IS NOT NULL)))
);

-- Accepting an offer after the admission has expired still records consumed_at. The old check
-- required every consumed_at to precede the admission expiry, which that path cannot satisfy.
ALTER TABLE queue_entry DROP CONSTRAINT queue_entry_consumed_ck;
ALTER TABLE queue_entry ADD CONSTRAINT queue_entry_consumed_ck CHECK (
    consumed_at IS NULL
    OR admission_expires_at IS NULL
    OR consumed_at < admission_expires_at
    OR status = 'CONSUMED'
);

-- A protected showtime can be cancelled before or after the draw (D21).
ALTER TABLE admission_queue DROP CONSTRAINT admission_queue_status_ck;
ALTER TABLE admission_queue ADD CONSTRAINT admission_queue_status_ck
    CHECK (status IN ('OPEN', 'DRAWN', 'CLOSED'));

ALTER TABLE admission_queue DROP CONSTRAINT admission_queue_drawn_ck;
ALTER TABLE admission_queue ADD CONSTRAINT admission_queue_drawn_ck CHECK (
    (status = 'OPEN' AND drawn_at IS NULL)
    OR (status = 'DRAWN' AND drawn_at IS NOT NULL AND drawn_at >= window_closes_at)
    OR (status = 'CLOSED' AND (drawn_at IS NULL OR drawn_at >= window_closes_at))
);
