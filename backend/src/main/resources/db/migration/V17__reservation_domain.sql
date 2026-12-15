-- Domain tag for Approach B (visa façade): movie discovery filters MOVIE; visa APIs filter VISA.
-- DDL only — visa demo rows are seeded by the guarded application seeder, never Flyway DML.
-- DEFAULT 'MOVIE' keeps every existing and benchmark row on the movie path.

ALTER TABLE city
    ADD COLUMN reservation_domain text NOT NULL DEFAULT 'MOVIE',
    ADD CONSTRAINT city_reservation_domain_ck CHECK (reservation_domain IN ('MOVIE', 'VISA'));

ALTER TABLE theater
    ADD COLUMN reservation_domain text NOT NULL DEFAULT 'MOVIE',
    ADD CONSTRAINT theater_reservation_domain_ck CHECK (reservation_domain IN ('MOVIE', 'VISA'));

ALTER TABLE movie
    ADD COLUMN reservation_domain text NOT NULL DEFAULT 'MOVIE',
    ADD CONSTRAINT movie_reservation_domain_ck CHECK (reservation_domain IN ('MOVIE', 'VISA'));

CREATE INDEX city_reservation_domain_idx ON city (reservation_domain);
CREATE INDEX theater_reservation_domain_idx ON theater (reservation_domain);
CREATE INDEX movie_reservation_domain_idx ON movie (reservation_domain);
