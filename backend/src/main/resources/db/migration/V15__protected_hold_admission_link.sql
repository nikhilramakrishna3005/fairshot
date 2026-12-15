-- Links a protected hold to the queue entry whose admission created it (docs/fairness-model.md
-- §9 invariants 6-7). NULL for first-come-first-served holds, which the composite foreign key
-- then does not check.

ALTER TABLE seat_hold ADD COLUMN queue_entry_id bigint;

ALTER TABLE seat_hold
    -- Each admission yields at most one hold.
    ADD CONSTRAINT seat_hold_queue_entry_uk UNIQUE (queue_entry_id),
    -- The admission belongs to the same customer and showtime as the hold.
    ADD CONSTRAINT seat_hold_queue_entry_fk FOREIGN KEY (queue_entry_id, customer_id, showtime_id)
        REFERENCES queue_entry (id, customer_id, showtime_id);
