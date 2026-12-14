-- Prepended to every benchmark SQL script. Stops the script before any statement runs unless the
-- connected database is a benchmark database (name ending in _bench). The normal stack's
-- database (movie_booking) can therefore never be seeded, reset or checked by these scripts.
DO $$
BEGIN
    IF current_database() !~ '_bench$' THEN
        RAISE EXCEPTION 'FAIRSHOT_GUARD: refusing to run benchmark SQL against database "%"; only databases named *_bench are allowed',
            current_database();
    END IF;
END
$$;
