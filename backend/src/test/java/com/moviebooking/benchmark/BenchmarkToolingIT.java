package com.moviebooking.benchmark;

import static org.assertj.core.api.Assertions.assertThat;

import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.Container.ExecResult;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;
import org.testcontainers.utility.MountableFile;

/**
 * Runs the benchmark SQL in {@code benchmarks/sql} through psql, exactly as the benchmark scripts
 * do, against a Flyway-migrated database named {@code checker_bench}. Covers the database guard,
 * seed reproducibility and the invariant checker on valid data and on deliberately broken data.
 */
@Testcontainers
class BenchmarkToolingIT {

    private static final Path SQL_DIR = Path.of("..", "benchmarks", "sql").toAbsolutePath().normalize();
    private static final String DATABASE = "checker_bench";
    private static final Instant T0 = Instant.parse("2026-12-14T12:00:00Z");
    private static final BigDecimal PRICE = new BigDecimal("15.00");
    private static final String SEED_VARS = "-v seed=it-seed -v seat_count=8 -v seats_per_row=4 -v customer_count=10"
            + " -v sniper_count=2 -v hoarder_count=2 -v human_latencies=20,100,250 -v sniper_latency=0"
            + " -v starts_at=2030-06-01T18:00:00Z -v seat_price=15.00"
            + " -v password_hash='$2a$04$JXMELvzeMbXrEiK5Y4Xi5OynKs54QM9kHrbuVmVk1r6MfaYVGkRTG'";

    // Keep the image in sync with docker-compose.yml and TestcontainersConfiguration.
    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
            .withDatabaseName(DATABASE)
            .withCopyFileToContainer(MountableFile.forHostPath(SQL_DIR), "/bench/sql");

    private static JdbcTemplate jdbc;

    private long showtimeId;
    private List<Long> seats;
    private List<Long> customers;

    @BeforeAll
    static void migrateAndSeed() throws Exception {
        Flyway.configure().dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
                .load().migrate();
        jdbc = new JdbcTemplate(new DriverManagerDataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(),
                POSTGRES.getPassword()));
        ExecResult seeded = psql(DATABASE, SEED_VARS, "guard.sql", "bench-schema.sql", "seed.sql");
        assertThat(seeded.getExitCode()).as(seeded.getStderr()).isZero();
    }

    @BeforeEach
    void loadFixtureIds() {
        showtimeId = jdbc.queryForObject("""
                SELECT st.id FROM showtime st
                JOIN screen sc ON sc.id = st.screen_id AND sc.name = 'Arena'
                JOIN theater t ON t.id = sc.theater_id AND t.name = 'FairShot Benchmark Arena'""", Long.class);
        seats = jdbc.queryForList("SELECT seat_id FROM show_seat WHERE showtime_id = ? ORDER BY seat_id", Long.class,
                showtimeId);
        customers = jdbc.queryForList("SELECT user_id FROM bench.synthetic_account ORDER BY ordinal", Long.class);
    }

    @AfterEach
    void resetRunState() throws Exception {
        ExecResult reset = psql(DATABASE, "", "guard.sql", "reset-run-state.sql");
        assertThat(reset.getExitCode()).as(reset.getStderr()).isZero();
        jdbc.execute("""
                DO $$ BEGIN
                    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'booking_seat_showtime_seat_uk') THEN
                        ALTER TABLE booking_seat ADD CONSTRAINT booking_seat_showtime_seat_uk UNIQUE (showtime_id, seat_id);
                    END IF;
                    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'show_seat_status_shape_ck') THEN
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
                    END IF;
                END $$""");
    }

    // --- Seed --------------------------------------------------------------------------------

    @Test
    void seedCreatesTheConfiguredInventoryAccountsAndLabels() {
        assertThat(seats).hasSize(8);
        assertThat(customers).hasSize(10);
        assertThat(jdbc.queryForList("""
                SELECT workload_class || ':' || count(*) FROM bench.synthetic_account
                GROUP BY workload_class ORDER BY workload_class""", String.class))
                .containsExactly("HOARDER:2", "HUMAN:6", "SNIPER_BOT:2");
        assertThat(jdbc.queryForList("""
                SELECT DISTINCT latency_ms FROM bench.synthetic_account
                WHERE workload_class = 'HUMAN' ORDER BY latency_ms""", Integer.class))
                .containsExactly(20, 100, 250);
        assertThat(jdbc.queryForList("""
                SELECT DISTINCT latency_ms FROM bench.synthetic_account WHERE workload_class = 'SNIPER_BOT'""",
                Integer.class)).containsExactly(0);
        assertThat(jdbc.queryForList("""
                SELECT DISTINCT u.password_hash LIKE '$2a$04$%' FROM app_user u
                JOIN bench.synthetic_account s ON s.user_id = u.id""", Boolean.class)).containsExactly(true);
        assertThat(jdbc.queryForList("SELECT username FROM bench.synthetic_account ORDER BY ordinal", String.class))
                .allMatch(name -> name.matches("bench\\.u\\d{4}"));
    }

    @Test
    void reseedingWithTheSameParametersChangesNothing() throws Exception {
        String before = fingerprint();

        ExecResult again = psql(DATABASE, SEED_VARS, "guard.sql", "bench-schema.sql", "seed.sql");

        assertThat(again.getExitCode()).as(again.getStderr()).isZero();
        assertThat(fingerprint()).isEqualTo(before);
    }

    @Test
    void reseedingWithDifferentParametersIsRefusedAndChangesNothing() throws Exception {
        String before = fingerprint();

        ExecResult other = psql(DATABASE, SEED_VARS.replace("seed=it-seed", "seed=other-seed"),
                "guard.sql", "bench-schema.sql", "seed.sql");

        assertThat(other.getExitCode()).isNotZero();
        assertThat(other.getStderr()).contains("FAIRSHOT_SEED");
        assertThat(fingerprint()).isEqualTo(before);
    }

    // --- Guard -------------------------------------------------------------------------------

    @Test
    void benchmarkSqlRefusesADatabaseNotNamedAsABenchmarkDatabase() throws Exception {
        createDatabase("movie_booking");

        for (String script : List.of("seed.sql", "reset-run-state.sql", "check-invariants.sql")) {
            ExecResult result = psql("movie_booking", SEED_VARS, "guard.sql", script);
            assertThat(result.getExitCode()).as(script).isNotZero();
            assertThat(result.getStderr()).as(script).contains("FAIRSHOT_GUARD");
        }
        assertThat(psql("movie_booking", "", "guard.sql", "bench-schema.sql").getStderr()).contains("FAIRSHOT_GUARD");
    }

    @Test
    void resetRefusesABenchmarkNamedDatabaseWithoutTheBenchMarker() throws Exception {
        createDatabase("unmarked_bench");

        ExecResult result = psql("unmarked_bench", "", "guard.sql", "reset-run-state.sql");

        assertThat(result.getExitCode()).isNotZero();
        assertThat(result.getStderr()).contains("bench schema marker missing");
    }

    // --- Invariant checker: valid data ----------------------------------------------------------

    @Test
    void validRunPassesAndReportsUnresolvedPaymentsSeparately() throws Exception {
        validRun();

        ExecResult result = check();

        assertThat(result.getExitCode()).as(result.getStdout() + result.getStderr()).isZero();
        assertThat(result.getStdout()).contains("RESULT: PASS")
                .contains("money captured; needs confirmation or void")
                .contains("no ledger entry; outcome unknown")
                .doesNotContain("FAIRSHOT_INVARIANT_VIOLATION");
    }

    // --- Invariant checker: broken data -------------------------------------------------------

    @Test
    void doubleBookedSeatFailsEvenWithoutTheUniqueConstraint() throws Exception {
        validRun();
        // The constraint makes this state impossible in practice; dropping it here proves the
        // checker detects it independently.
        jdbc.execute("ALTER TABLE booking_seat DROP CONSTRAINT booking_seat_showtime_seat_uk");
        UUID hold = hold(customers.get(4), List.of(), "CONVERTED");
        UUID attempt = attempt(hold, "key-double", "SUCCEEDED", "CAPTURED", null);
        UUID booking = booking(hold, attempt, customers.get(4), T0.plusSeconds(5));
        jdbc.update("INSERT INTO booking_seat (booking_id, showtime_id, seat_id) VALUES (?, ?, ?)", booking,
                showtimeId, seats.get(0));

        assertFailsWith("DOUBLE_BOOKED_SEAT", "BOOKING_SEAT_NOT_BOOKED");
    }

    @Test
    void duplicateCaptureForOneHoldFails() throws Exception {
        UUID hold = validRun();
        attempt(hold, "key-second-capture", "DECLINED", "CAPTURED", "PROVIDER_DECLINED");

        assertFailsWith("DUPLICATE_CAPTURE", "CAPTURE_ON_FAILED_PAYMENT");
    }

    @Test
    void bookingWhoseHoldIsNotConvertedFails() throws Exception {
        UUID hold = validRun();
        jdbc.update("UPDATE seat_hold SET status = 'ACTIVE' WHERE id = ?", hold);

        assertFailsWith("BOOKING_HOLD_NOT_CONVERTED");
    }

    @Test
    void bookedSeatWithoutBookingSeatFails() throws Exception {
        UUID hold = validRun();
        jdbc.update("DELETE FROM booking_seat WHERE booking_id = (SELECT id FROM booking WHERE hold_id = ?)", hold);

        assertFailsWith("BOOKED_SEAT_WITHOUT_BOOKING_SEAT", "BOOKING_WITHOUT_SEATS");
    }

    @Test
    void convertedHoldWithoutBookingFails() throws Exception {
        validRun();
        hold(customers.get(4), List.of(seats.get(4)), "CONVERTED");

        assertFailsWith("CONVERTED_HOLD_WITHOUT_BOOKING");
    }

    @Test
    void bookingCreatedAfterHoldExpiryFails() throws Exception {
        UUID hold = validRun();
        jdbc.update("UPDATE booking SET created_at = ? WHERE hold_id = ?", at(T0.plusSeconds(16)), hold);

        assertFailsWith("BOOKING_AFTER_HOLD_EXPIRY");
    }

    @Test
    void capturedPaymentWithoutBookingFails() throws Exception {
        validRun();
        UUID hold = hold(customers.get(4), List.of(seats.get(4)), "ACTIVE");
        attempt(hold, "key-no-booking", "SUCCEEDED", "CAPTURED", null);

        assertFailsWith("SUCCEEDED_PAYMENT_WITHOUT_BOOKING");
    }

    @Test
    void settledAttemptsThatDisagreeWithTheLedgerFail() throws Exception {
        validRun();
        jdbc.update("UPDATE simulated_provider_charge SET status = 'CAPTURED' WHERE idempotency_key = 'key-voided'");
        jdbc.update("DELETE FROM simulated_provider_charge WHERE idempotency_key = 'key-declined'");
        jdbc.update("""
                INSERT INTO simulated_provider_charge (idempotency_key, amount, status, created_at, updated_at)
                VALUES ('key-orphan', 15.00, 'CAPTURED', ?, ?)""", at(T0), at(T0));

        assertFailsWith("VOID_NOT_CONFIRMED", "CAPTURE_ON_FAILED_PAYMENT", "DECLINE_NOT_CONFIRMED",
                "CAPTURE_WITHOUT_PAYMENT_ATTEMPT");
    }

    @Test
    void benchmarkHoldWithTwoSeatsFails() throws Exception {
        validRun();
        hold(customers.get(4), List.of(seats.get(4), seats.get(5)), "ACTIVE");

        assertFailsWith("BENCHMARK_HOLD_SEAT_COUNT");
    }

    @Test
    void protectedReleasedAndOfferedFixturesPass() throws Exception {
        long admitted = protectedSale();
        long finished = queueEntry(customers.get(8), "ADMITTED", T0.plusSeconds(90));
        UUID hold = claim(finished, seats.get(1), T0.plusSeconds(1));
        released(seats.get(1));
        jdbc.update("UPDATE seat_hold SET status = 'RELEASED' WHERE id = ?", hold);
        long offered = queueEntry(customers.get(6), "OFFERED", null);
        long waiting = queueEntry(customers.get(7), "WAITING", null);
        offered(seats.get(0), offered, T0.plusSeconds(60));
        offered(seats.get(1), admitted, T0.plusSeconds(60));
        assertThat(waiting).isPositive();

        ExecResult result = check();

        assertThat(result.getExitCode()).as(result.getStdout() + result.getStderr()).isZero();
        assertThat(result.getStdout()).contains("RESULT: PASS").doesNotContain("FAIRSHOT_INVARIANT_VIOLATION");
    }

    @Test
    void aReleasedSeatThatStillNamesAnOwnerFails() throws Exception {
        validRun();
        long entry = queueEntry(customers.get(4), "WAITING", null);
        // The shape check already forbids this row; drop it so the SQL checker is proven alone.
        jdbc.execute("ALTER TABLE show_seat DROP CONSTRAINT show_seat_status_shape_ck");
        jdbc.update("""
                UPDATE show_seat SET status = 'RELEASED', hold_id = NULL, hold_expires_at = NULL, booking_id = NULL,
                                     offer_entry_id = ?, offer_expires_at = NULL
                WHERE showtime_id = ? AND seat_id = ?""", entry, showtimeId, seats.get(4));

        assertFailsWith("RELEASED_SEAT_HAS_OWNER");
    }

    @Test
    void anOfferToAConsumedEntryFails() throws Exception {
        validRun();
        long consumed = queueEntry(customers.get(4), "CONSUMED", null);
        offered(seats.get(4), consumed, T0.plusSeconds(60));

        assertFailsWith("OFFER_ENTRY_NOT_ELIGIBLE");
    }

    // --- Protected sale history -------------------------------------------------------------------

    @Test
    void aWholeProtectedSalePasses() throws Exception {
        protectedSale();

        ExecResult result = check();

        assertThat(result.getExitCode()).as(result.getStdout() + result.getStderr()).isZero();
    }

    @Test
    void moreOutstandingAdmissionsThanTheCapFails() throws Exception {
        protectedSale();
        jdbc.update("UPDATE bench.run_config SET admission_cap = 1");

        assertFailsWith("ADMISSION_CAPACITY_EXCEEDED");
    }

    @Test
    void moreOutstandingAdmissionsThanAvailableSeatsFailsEvenIfItWasTemporary() throws Exception {
        protectedSale();
        // One admission is outstanding while no seat is AVAILABLE; then the seats come back.
        List<Long> rest = seats.subList(1, 8);
        rest.forEach(seat -> jdbc.update("""
                UPDATE show_seat SET status = 'RELEASED' WHERE showtime_id = ? AND seat_id = ?""", showtimeId, seat));
        jdbc.update("UPDATE show_seat SET status = 'AVAILABLE' WHERE showtime_id = ? AND status = 'RELEASED'", showtimeId);

        assertFailsWith("ADMISSION_CAPACITY_EXCEEDED");
    }

    @Test
    void aHoldWithoutAQueueEntryOnAProtectedShowtimeFails() throws Exception {
        protectedSale();
        hold(customers.get(8), List.of(seats.get(7)), "ACTIVE");

        assertFailsWith("HOLD_WITHOUT_TURN");
    }

    @Test
    void claimingAReleasedSeatDirectlyFails() throws Exception {
        long entry = protectedSale();
        released(seats.get(7));
        claim(entry, seats.get(7), T0.plusSeconds(2));

        assertFailsWith("UNAUTHORIZED_DIRECT_CLAIM");
    }

    @Test
    void claimingASeatAfterTheAdmissionExpiredFails() throws Exception {
        long entry = protectedSale();
        claim(entry, seats.get(7), T0.plusSeconds(121));

        assertFailsWith("CLAIM_WITHOUT_LIVE_ADMISSION");
    }

    @Test
    void takingASeatOfferedToSomeoneElseFails() throws Exception {
        long entry = protectedSale();
        long owner = queueEntry(customers.get(6), "OFFERED", null);
        released(seats.get(0));
        offered(seats.get(0), owner, T0.plusSeconds(60));
        claim(entry, seats.get(0), T0.plusSeconds(3));

        assertFailsWith("OFFER_NOT_EXCLUSIVE");
    }

    @Test
    void acceptingAnExpiredOfferFails() throws Exception {
        protectedSale();
        long owner = queueEntry(customers.get(6), "OFFERED", null);
        released(seats.get(0));
        offered(seats.get(0), owner, T0.plusSeconds(60));
        claim(owner, seats.get(0), T0.plusSeconds(60));

        assertFailsWith("OFFER_NOT_EXCLUSIVE");
    }

    @Test
    void passingALiveOfferToAnotherEntryFails() throws Exception {
        protectedSale();
        long first = queueEntry(customers.get(6), "OFFERED", null);
        long second = queueEntry(customers.get(7), "OFFERED", null);
        released(seats.get(0));
        Instant future = Instant.now().plusSeconds(3600);
        offered(seats.get(0), first, future);
        offered(seats.get(0), second, future);

        assertFailsWith("OFFER_WITHDRAWN_EARLY");
    }

    @Test
    void offeringASeatNobodyEverHeldFails() throws Exception {
        protectedSale();
        offered(seats.get(7), queueEntry(customers.get(6), "OFFERED", null), T0.plusSeconds(60));

        assertFailsWith("OFFER_OF_NEVER_HELD_SEAT");
    }

    @Test
    void servingALowerRankFirstFails() throws Exception {
        protectedSale();
        long waiting = queueEntry(customers.get(6), "WAITING", null);
        queueEntry(customers.get(7), "ADMITTED", null);
        assertThat(waiting).isPositive();

        assertFailsWith("TURN_OUT_OF_RANK_ORDER");
    }

    @Test
    void aTurnGivenBeforeTheDrawFails() throws Exception {
        protectedSale();
        jdbc.update("""
                UPDATE admission_queue SET drawn_at = now() + interval '1 hour', window_closes_at = now() + interval '1 hour',
                    opens_at = now() + interval '58 minutes'""");

        assertFailsWith("TURN_BEFORE_DRAW");
    }

    @Test
    void aConsumedEntryWithoutAHoldFails() throws Exception {
        protectedSale();
        queueEntry(customers.get(6), "CONSUMED", null);

        assertFailsWith("TURN_AND_HOLD_DISAGREE");
    }

    @Test
    void aLateEntryRankedAheadOfTheDrawFails() throws Exception {
        protectedSale();
        jdbc.update("UPDATE queue_entry SET band = 'LATE' WHERE rank = 1");

        assertFailsWith("LATE_ENTRY_RANKED_EARLY");
    }

    @Test
    void aRunThatDidNotUseItsRecordedPolicyOrSettingsFails() throws Exception {
        protectedSale();
        jdbc.update("UPDATE bench.run_config SET policy = 'fcfs', opening_window_seconds = 30, admission_ttl_seconds = 60");
        assertFailsWith("POLICY_MISMATCH", "QUEUE_WINDOW_MISMATCH", "ADMISSION_TTL_MISMATCH");

        jdbc.update("DELETE FROM bench.run_config");
        assertFailsWith("RUN_SETTINGS_MISSING");
    }

    // --- Inventory attribution -------------------------------------------------------------------

    @Test
    void onlySeatsAnotherHoldHadTakenCountAsReleasedInventory() throws Exception {
        // Initial: taken by its booking's own hold. Released: an expired hold had it first.
        book(hold(customers.get(0), List.of(seats.get(0)), "CONVERTED"), 0);
        hold(customers.get(1), List.of(seats.get(1)), "EXPIRED");
        book(hold(customers.get(2), List.of(seats.get(1)), "CONVERTED"), 2);
        // Left over by the setup cohort: never held by anyone, so it is initial inventory even
        // though it is booked after other seats were released.
        book(hold(customers.get(3), List.of(seats.get(7)), "CONVERTED"), 3);

        assertThat(exportedBookings()).containsExactlyInAnyOrder(
                customers.get(0) + ",f,AVAILABLE,", customers.get(2) + ",t,AVAILABLE," + customers.get(1),
                customers.get(3) + ",f,AVAILABLE,");
    }

    @Test
    void anAcceptedOfferCountsAsReleasedInventory() throws Exception {
        protectedSale();
        long owner = queueEntry(customers.get(6), "OFFERED", null);
        released(seats.get(0));
        offered(seats.get(0), owner, T0.plusSeconds(60));
        UUID hold = claim(owner, seats.get(0), T0.plusSeconds(5));
        jdbc.update("UPDATE seat_hold SET status = 'CONVERTED' WHERE id = ?", hold);
        book(hold, 6);

        assertThat(exportedBookings()).containsExactly(customers.get(6) + ",t,OFFERED," + customers.get(4));
    }

    // --- Reset -----------------------------------------------------------------------------------

    @Test
    void resetRemovesTheQueueItsDrawOffersAndInstrumentation() throws Exception {
        protectedSale();
        offered(seats.get(0), queueEntry(customers.get(6), "OFFERED", null), T0.plusSeconds(60));

        ExecResult reset = psql(DATABASE, "", "guard.sql", "reset-run-state.sql");

        assertThat(reset.getExitCode()).as(reset.getStderr()).isZero();
        for (String table : List.of("admission_queue", "queue_entry", "seat_hold", "payment_attempt", "booking",
                "simulated_provider_charge", "bench.seat_event", "bench.queue_event", "bench.run_config")) {
            assertThat(jdbc.queryForObject("SELECT count(*) FROM " + table, Integer.class)).as(table).isZero();
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE'",
                Integer.class, showtimeId)).isEqualTo(8);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM bench.synthetic_account", Integer.class)).isEqualTo(10);
    }

    @Test
    void theBenchmarkAdministratorManagesOnlyTheBenchmarkTheater() {
        assertThat(jdbc.queryForList("""
                SELECT t.name FROM app_user u JOIN theater_admin_assignment a ON a.user_id = u.id
                JOIN theater t ON t.id = a.theater_id WHERE u.username = 'bench.admin'""", String.class))
                .containsExactly("FairShot Benchmark Arena");
    }

    /**
     * Two admitted entries. The first (customer 4) held seat 0, which was released again, so its
     * turn is over; the second (customer 5, returned) is still outstanding.
     */
    private long protectedSale() {
        jdbc.update("""
                INSERT INTO bench.run_config (policy, admission_cap, admission_ttl_seconds, opening_window_seconds)
                VALUES ('fairshot', 10, 120, 120)""");
        long first = queueEntry(customers.get(4), "ADMITTED", T0.plusSeconds(90));
        long second = queueEntry(customers.get(5), "ADMITTED", T0.plusSeconds(90));
        UUID hold = claim(first, seats.get(0), T0.plusSeconds(1));
        jdbc.update("UPDATE show_seat SET status = 'RELEASED', hold_id = NULL, hold_expires_at = NULL WHERE hold_id = ?", hold);
        jdbc.update("UPDATE seat_hold SET status = 'RELEASED' WHERE id = ?", hold);
        return second;
    }

    /** A hold created by a queue entry, whatever the seat's state, as a faulty application might. */
    private UUID claim(long entryId, long seatId, Instant at) {
        UUID id = UUID.randomUUID();
        long customerId = jdbc.queryForObject("SELECT customer_id FROM queue_entry WHERE id = ?", Long.class, entryId);
        jdbc.update("""
                INSERT INTO seat_hold (id, customer_id, showtime_id, status, expires_at, created_at, queue_entry_id)
                VALUES (?, ?, ?, 'ACTIVE', ?, ?, ?)""", id, customerId, showtimeId, at(at.plusSeconds(15)), at(at), entryId);
        jdbc.update("""
                UPDATE show_seat SET status = 'HELD', hold_id = ?, hold_expires_at = ?, offer_entry_id = NULL,
                                     offer_expires_at = NULL
                WHERE showtime_id = ? AND seat_id = ?""", id, at(at.plusSeconds(15)), showtimeId, seatId);
        jdbc.update("UPDATE queue_entry SET status = 'CONSUMED', consumed_at = ? WHERE id = ?", at(at), entryId);
        return id;
    }

    private void book(UUID hold, int customer) {
        booking(hold, attempt(hold, "key-" + hold, "SUCCEEDED", "CAPTURED", null), customers.get(customer), T0.plusSeconds(5));
    }

    /** customer, from_released, claimed_from, previous customer, as benchmarks/run-experiment.sh exports them. */
    private static List<String> exportedBookings() throws Exception {
        String sql = Files.readString(SQL_DIR.resolve("export/bookings.sql")).lines()
                .filter(line -> !line.startsWith("--")).collect(Collectors.joining("\n"));
        return jdbc.query("SELECT * FROM (" + sql + ") b", (rs, row) -> rs.getLong("user_id") + ","
                + (rs.getBoolean("from_released") ? "t" : "f") + "," + rs.getString("claimed_from") + ","
                + (rs.getString("previous_user_id") == null ? "" : rs.getString("previous_user_id")));
    }

    /**
     * A converted, paid booking (returned), a hold whose late capture was voided, a hold whose
     * timed-out payment captured but is unresolved, and a hold with a decline followed by a
     * payment still pending.
     */
    private UUID validRun() {
        UUID booked = hold(customers.get(0), List.of(seats.get(0)), "CONVERTED");
        UUID paid = attempt(booked, "key-paid", "SUCCEEDED", "CAPTURED", null);
        booking(booked, paid, customers.get(0), T0.plusSeconds(5));

        UUID expired = hold(customers.get(1), List.of(seats.get(1)), "EXPIRED");
        attempt(expired, "key-voided", "VOIDED", "VOIDED", null);

        UUID unresolved = hold(customers.get(2), List.of(seats.get(2)), "ACTIVE");
        attempt(unresolved, "key-unknown", "UNKNOWN", "CAPTURED", null);

        UUID retried = hold(customers.get(3), List.of(seats.get(3)), "ACTIVE");
        attempt(retried, "key-declined", "DECLINED", "DECLINED", "PROVIDER_DECLINED");
        attempt(retried, "key-pending", "PENDING", null, null);
        return booked;
    }

    /** Inserts a hold and holds its seats (recorded by the bench trigger), then applies {@code status}. */
    private UUID hold(long customerId, List<Long> seatIds, String status) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO seat_hold (id, customer_id, showtime_id, status, expires_at, created_at)
                VALUES (?, ?, ?, 'ACTIVE', ?, ?)""", id, customerId, showtimeId, at(T0.plusSeconds(15)), at(T0));
        for (long seat : seatIds) {
            jdbc.update("""
                    UPDATE show_seat SET status = 'HELD', hold_id = ?, hold_expires_at = ?
                    WHERE showtime_id = ? AND seat_id = ?""", id, at(T0.plusSeconds(15)), showtimeId, seat);
        }
        if (status.equals("EXPIRED") || status.equals("RELEASED")) {
            jdbc.update("""
                    UPDATE show_seat SET status = 'AVAILABLE', hold_id = NULL, hold_expires_at = NULL
                    WHERE hold_id = ?""", id);
        }
        jdbc.update("UPDATE seat_hold SET status = ? WHERE id = ?", status, id);
        return id;
    }

    private UUID attempt(UUID holdId, String key, String status, String ledgerStatus, String failureReason) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO payment_attempt (id, hold_id, idempotency_key, scenario, amount, status, failure_reason,
                                             created_at, updated_at)
                VALUES (?, ?, ?, 'SUCCESS', ?, ?, ?, ?, ?)""", id, holdId, key, PRICE, status, failureReason, at(T0),
                at(T0.plusSeconds(1)));
        if (ledgerStatus != null) {
            jdbc.update("""
                    INSERT INTO simulated_provider_charge (idempotency_key, amount, status, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?)""", key, PRICE, ledgerStatus, at(T0), at(T0.plusSeconds(1)));
        }
        return id;
    }

    /** Books every seat the hold still owns, as the confirmation transaction would. */
    private UUID booking(UUID holdId, UUID attemptId, long customerId, Instant createdAt) {
        UUID id = UUID.randomUUID();
        List<Long> held = new ArrayList<>(jdbc.queryForList(
                "SELECT seat_id FROM show_seat WHERE hold_id = ? ORDER BY seat_id", Long.class, holdId));
        BigDecimal total = PRICE.multiply(BigDecimal.valueOf(Math.max(held.size(), 1)));
        jdbc.update("""
                INSERT INTO booking (id, reference, customer_id, showtime_id, hold_id, payment_attempt_id, total_amount,
                                     status, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?)""", id,
                id.toString().replace("-", "").substring(0, 10).toUpperCase(), customerId, showtimeId, holdId,
                attemptId, total, at(createdAt));
        for (long seat : held) {
            jdbc.update("INSERT INTO booking_seat (booking_id, showtime_id, seat_id) VALUES (?, ?, ?)", id, showtimeId,
                    seat);
            jdbc.update("""
                    UPDATE show_seat SET status = 'BOOKED', booking_id = ?, hold_id = NULL, hold_expires_at = NULL
                    WHERE showtime_id = ? AND seat_id = ?""", id, showtimeId, seat);
        }
        return id;
    }

    private void assertFailsWith(String... invariants) throws Exception {
        ExecResult result = check();
        assertThat(result.getExitCode()).as(result.getStdout()).isNotZero();
        assertThat(result.getStdout()).contains("RESULT: FAIL").contains(invariants);
        assertThat(result.getStderr()).contains("FAIRSHOT_INVARIANT_VIOLATION");
    }

    private static ExecResult check() throws Exception {
        return psql(DATABASE, "", "guard.sql", "check-invariants.sql");
    }

    private String fingerprint() {
        return jdbc.queryForObject("""
                SELECT md5(string_agg(s.username || ':' || s.workload_class || ':' || s.latency_ms || ':' || u.password_hash,
                                      ',' ORDER BY s.ordinal))
                       || (SELECT count(*) FROM app_user) || ':' || (SELECT count(*) FROM seat)
                       || ':' || (SELECT count(*) FROM showtime) || ':' || (SELECT count(*) FROM show_seat)
                FROM bench.synthetic_account s JOIN app_user u ON u.id = s.user_id""", String.class);
    }

    private static void createDatabase(String name) {
        jdbc.execute("DROP DATABASE IF EXISTS " + name);
        jdbc.execute("CREATE DATABASE " + name);
    }

    /** Pipes the given benchmark SQL files into psql inside the container, like benchmarks/lib.sh does. */
    private static ExecResult psql(String database, String vars, String... files) throws Exception {
        StringBuilder paths = new StringBuilder();
        for (String file : files) {
            paths.append(" /bench/sql/").append(file);
        }
        return POSTGRES.execInContainer("sh", "-c", "cat" + paths + " | psql -X -q -v ON_ERROR_STOP=1 -P pager=off -U "
                + POSTGRES.getUsername() + " -d " + database + " " + vars);
    }

    private long queueEntry(long customerId, String status, Instant admissionExpiresAt) {
        Long queueId = jdbc.query("SELECT id FROM admission_queue WHERE showtime_id = ?",
                rs -> rs.next() ? rs.getLong(1) : null, showtimeId);
        if (queueId == null) {
            jdbc.update("""
                    INSERT INTO admission_queue (showtime_id, opens_at, window_closes_at, status, drawn_at, created_at)
                    VALUES (?, ?, ?, 'DRAWN', ?, ?)""", showtimeId, at(T0.minusSeconds(120)), at(T0), at(T0), at(T0));
            queueId = jdbc.queryForObject("SELECT id FROM admission_queue WHERE showtime_id = ?", Long.class,
                    showtimeId);
        }
        int rank = jdbc.queryForObject(
                "SELECT coalesce(max(rank), 0) + 1 FROM queue_entry WHERE queue_id = ?", Integer.class, queueId);
        boolean admittedShape = status.equals("ADMITTED") || status.equals("CONSUMED");
        UUID admissionId = admittedShape ? UUID.randomUUID() : null;
        OffsetDateTime admittedAt = admittedShape ? at(T0.minusSeconds(30)) : null;
        OffsetDateTime expiresAt = admittedShape
                ? at(admissionExpiresAt != null ? admissionExpiresAt : T0.plusSeconds(120))
                : null;
        OffsetDateTime consumedAt = status.equals("CONSUMED") ? at(T0) : null;
        jdbc.update("""
                INSERT INTO queue_entry (queue_id, showtime_id, customer_id, status, band, joined_at, rank,
                                         admission_id, admitted_at, admission_expires_at, consumed_at)
                VALUES (?, ?, ?, ?, 'OPENING', ?, ?, ?, ?, ?, ?)""",
                queueId, showtimeId, customerId, status, at(T0.minusSeconds(60)), rank, admissionId, admittedAt,
                expiresAt, consumedAt);
        return jdbc.queryForObject("""
                SELECT id FROM queue_entry WHERE showtime_id = ? AND customer_id = ?""", Long.class, showtimeId,
                customerId);
    }

    private void released(long seatId) {
        jdbc.update("""
                UPDATE show_seat SET status = 'RELEASED', hold_id = NULL, hold_expires_at = NULL, booking_id = NULL,
                                     offer_entry_id = NULL, offer_expires_at = NULL
                WHERE showtime_id = ? AND seat_id = ?""", showtimeId, seatId);
    }

    private void offered(long seatId, long entryId, Instant until) {
        jdbc.update("""
                UPDATE show_seat SET status = 'OFFERED', hold_id = NULL, hold_expires_at = NULL, booking_id = NULL,
                                     offer_entry_id = ?, offer_expires_at = ?
                WHERE showtime_id = ? AND seat_id = ?""", entryId, at(until), showtimeId, seatId);
    }

    private static OffsetDateTime at(Instant instant) {
        return instant.atOffset(ZoneOffset.UTC);
    }
}
