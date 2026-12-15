-- Creates the local-only theater admin "e2e.visa-admin" and assigns it to every VISA theater, so
-- Playwright and the demo driver can schedule and protect fresh appointment slots through the
-- real admin API. The seeder creates VISA theaters without any admin assignment.
--
-- Runs only against throwaway stacks: psql must pass -v expected_db=<name>, and the script
-- aborts unless current_database() equals it and the name is one of the allowed throwaway
-- databases. It is never a Flyway migration, so it cannot reach the demo or benchmark databases.
--
-- The password hash is copied from the seeded admin.dallas row (no new hashing dependency), so
-- the password is the documented demo password "dallas-admin-demo". Idempotent.

\set ON_ERROR_STOP on

\o /dev/null
SELECT set_config('fairshot.expected_db', :'expected_db', false);
\o

DO $$
BEGIN
    IF current_database() <> current_setting('fairshot.expected_db')
       OR current_database() NOT IN ('fairshot_e2e', 'fairshot_demo') THEN
        RAISE EXCEPTION 'refusing to create the visa test admin in database %', current_database();
    END IF;
END
$$;

INSERT INTO app_user (username, password_hash, role, display_name, created_at)
SELECT 'e2e.visa-admin', password_hash, role, 'Visa slot admin (local tests and demo)', created_at
FROM app_user
WHERE username = 'admin.dallas'
ON CONFLICT (username) DO NOTHING;

INSERT INTO theater_admin_assignment (user_id, theater_id)
SELECT u.id, t.id
FROM app_user u
JOIN theater t ON t.reservation_domain = 'VISA'
WHERE u.username = 'e2e.visa-admin'
ON CONFLICT DO NOTHING;

SELECT count(*) AS visa_theaters_assigned
FROM theater_admin_assignment a
JOIN app_user u ON u.id = a.user_id
WHERE u.username = 'e2e.visa-admin';
