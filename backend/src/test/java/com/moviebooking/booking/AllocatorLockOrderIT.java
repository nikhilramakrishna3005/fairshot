package com.moviebooking.booking;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import javax.sql.DataSource;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;

import com.moviebooking.MutableClock;
import com.moviebooking.TestClockConfiguration;
import com.moviebooking.TestcontainersConfiguration;
import com.moviebooking.admission.AdmissionService;
import com.moviebooking.admission.AdmissionService.Allocation;
import com.moviebooking.booking.HoldService.HoldResult;
import com.moviebooking.config.ApiException;
import com.moviebooking.security.AuthenticatedUser;

/**
 * Conflict C9 (fairness model §7.3). A pass that takes a seat back and offers it again updates the
 * seat row twice, so PostgreSQL rechecks its foreign keys and needs a key-share lock on the
 * showtime. A request that locks the showtime and then waits for the queue row completes a cycle
 * unless the pass locked the showtime first.
 *
 * <p>Each test forces that interleaving: a separate connection stops the pass at its first
 * hold or seat lock, the request starts and blocks behind the pass, and only then may the pass go
 * on. Who waits for whom is read from PostgreSQL, so the outcome does not depend on thread timing.
 * The lock timeout is far above PostgreSQL's deadlock timeout (1 s), so a cycle always ends as a
 * deadlock and never as an ordinary lock timeout.
 */
@SpringBootTest(properties = "booking.lock-timeout=30s")
@Import({ TestcontainersConfiguration.class, TestClockConfiguration.class })
class AllocatorLockOrderIT {

    private static final Instant OPENS = TestClockConfiguration.START;
    private static final Instant CLOSES = OPENS.plusSeconds(60);

    @Autowired
    private MutableClock clock;
    @Autowired
    private JdbcTemplate jdbc;
    @Autowired
    private DataSource dataSource;
    @Autowired
    private AdmissionService admissions;
    @Autowired
    private AdmissionAllocator allocator;
    @Autowired
    private ProtectedSaleService protectedSales;
    @Autowired
    private HoldService holds;
    @Autowired
    private OfferService offers;
    @Autowired
    private ShowtimeCancellationService cancellation;

    private final ExecutorService threads = Executors.newFixedThreadPool(2);
    private HoldFixtures db;
    private ProtectedSaleFixtures queue;
    private long showtime;
    private List<AuthenticatedUser> people;

    @BeforeEach
    void setUp() {
        db = new HoldFixtures(jdbc);
        queue = new ProtectedSaleFixtures(jdbc);
        db.reset();
        clock.set(OPENS);
        showtime = db.showtimeAt("Starlight Cinemas Downtown");
        protectedSales.protect(showtime, OPENS, Duration.ofSeconds(60));
        people = db.createCustomers(6);
    }

    @AfterEach
    void stopThreads() {
        threads.shutdownNow();
    }

    @Test
    void aPassThatReoffersAnExpiredHoldDoesNotDeadlockWithAHoldRequest() throws Exception {
        HoldResult expiring = holdByAnEarlierCustomer(2);
        long taken = expiring.seatIds().getFirst();
        clock.set(expiring.expiresAt().minusSeconds(30));
        AuthenticatedUser admitted = join(2);
        AuthenticatedUser waiting = join(3);
        allocate();
        assertThat(queue.entryStatus(showtime, admitted.id())).isEqualTo("ADMITTED");
        long free = availableSeat();
        UUID admission = queue.admissionId(showtime, admitted.id());
        clock.set(expiring.expiresAt().plusSeconds(1));

        HoldResult hold = passOvertakenBy(lockHold(expiring.holdId()),
                () -> holds.createHold(admitted, showtime, List.of(free), admission));

        assertThat(hold.seatIds()).containsExactly(free);
        assertThat(queue.entryStatus(showtime, admitted.id())).isEqualTo("CONSUMED");
        assertThat(db.holdStatus(expiring.holdId())).isEqualTo("EXPIRED");
        assertOfferedOnlyTo(waiting, taken);
    }

    @Test
    void aPassThatReoffersAnExpiredHoldDoesNotDeadlockWithAnOfferAcceptance() throws Exception {
        HoldResult expiring = holdByAnEarlierCustomer(1);
        long taken = expiring.seatIds().getFirst();
        clock.set(expiring.expiresAt().minusSeconds(30));
        AuthenticatedUser owner = join(2);
        AuthenticatedUser waiting = join(3);
        long offered = releaseOneOccupiedSeat();
        allocate();
        assertOfferedOnlyTo(owner, offered);
        clock.set(expiring.expiresAt().plusSeconds(1));

        HoldResult hold = passOvertakenBy(lockHold(expiring.holdId()), () -> offers.accept(owner, showtime));

        assertThat(hold.seatIds()).containsExactly(offered);
        assertThat(queue.entryStatus(showtime, owner.id())).isEqualTo("CONSUMED");
        assertOfferedOnlyTo(waiting, taken);
    }

    @Test
    void aPassThatPassesAnExpiredOfferOnDoesNotDeadlockWithAHoldRequest() throws Exception {
        HoldResult earlier = holdByAnEarlierCustomer(2);
        long released = earlier.seatIds().getFirst();
        holds.releaseHold(people.get(1), earlier.holdId());
        clock.set(CLOSES.plusSeconds(1));
        AuthenticatedUser owner = join(2);
        AuthenticatedUser admitted = join(3);
        AuthenticatedUser next = join(4);
        allocate();
        assertOfferedOnlyTo(owner, released);
        assertThat(queue.entryStatus(showtime, admitted.id())).isEqualTo("ADMITTED");
        long free = availableSeat();
        UUID admission = queue.admissionId(showtime, admitted.id());
        clock.set(CLOSES.plusSeconds(62));

        HoldResult hold = passOvertakenBy(
                "SELECT 1 FROM show_seat WHERE showtime_id = " + showtime + " AND seat_id = " + released + " FOR UPDATE",
                () -> holds.createHold(admitted, showtime, List.of(free), admission));

        assertThat(hold.seatIds()).containsExactly(free);
        assertThat(queue.entryStatus(showtime, owner.id())).isEqualTo("FORFEITED");
        assertOfferedOnlyTo(next, released);
    }

    @Test
    void aPassThatReoffersAnExpiredHoldDoesNotDeadlockWithACancellation() throws Exception {
        HoldResult expiring = holdByAnEarlierCustomer(1);
        clock.set(expiring.expiresAt().plusSeconds(1));
        AuthenticatedUser waiting = join(2);

        assertThatThrownBy(() -> passOvertakenBy(lockHold(expiring.holdId()), () -> cancellation.cancel(showtime)))
                .isInstanceOfSatisfying(ApiException.class,
                        refused -> assertThat(refused.code()).isEqualTo("SHOWTIME_HAS_ACTIVE_HOLDS"));

        assertThat(db.showtimeStatus(showtime)).isEqualTo("SCHEDULED");
        assertOfferedOnlyTo(waiting, expiring.seatIds().getFirst());
    }

    /**
     * Runs the interleaving and returns the request's result. The pass must commit; a failure of
     * the request is thrown as it is.
     */
    private <T> T passOvertakenBy(String lockThatStopsThePass, Callable<T> request) throws Exception {
        long queueId = queue.queueId(showtime);
        Future<Allocation> pass;
        Future<T> overtaking;
        try (Connection gate = dataSource.getConnection(); Statement sql = gate.createStatement()) {
            gate.setAutoCommit(false);
            try {
                assertThat(sql.execute(lockThatStopsThePass)).isTrue();
                int gatePid = pid(sql);
                pass = threads.submit(() -> allocator.allocate(queueId));
                int passPid = awaitBlockedBy(gatePid, pass);
                overtaking = threads.submit(request);
                awaitBlockedBy(passPid, overtaking);
            } finally {
                gate.rollback();
            }
        }
        List<Throwable> failures = new ArrayList<>();
        T result = null;
        try {
            pass.get(60, TimeUnit.SECONDS);
        } catch (ExecutionException ex) {
            failures.add(ex.getCause());
        }
        try {
            result = overtaking.get(60, TimeUnit.SECONDS);
        } catch (ExecutionException ex) {
            failures.add(ex.getCause());
        }
        assertThat(failures).extracting(AllocatorLockOrderIT::sqlState).doesNotContain("40P01");
        if (!failures.isEmpty()) {
            throw (Exception) failures.getFirst();
        }
        return result;
    }

    private static int pid(Statement sql) throws SQLException {
        try (ResultSet row = sql.executeQuery("SELECT pg_backend_pid()")) {
            row.next();
            return row.getInt(1);
        }
    }

    /** Waits until PostgreSQL reports a connection blocked by {@code blocker}, and returns it. */
    private int awaitBlockedBy(int blocker, Future<?> task) {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
        while (System.nanoTime() < deadline && !task.isDone()) {
            List<Integer> blocked = jdbc.queryForList(
                    "SELECT pid FROM pg_stat_activity WHERE ? = ANY (pg_blocking_pids(pid))", Integer.class, blocker);
            if (!blocked.isEmpty()) {
                return blocked.getFirst();
            }
        }
        throw new AssertionError("nothing is blocked by connection " + blocker + "; task finished: " + task.isDone());
    }

    private static String lockHold(UUID holdId) {
        return "SELECT 1 FROM seat_hold WHERE id = '" + holdId + "' FOR UPDATE";
    }

    /** Person 1 is admitted after the draw and holds one of {@code openSeats} seats; person 0 occupies the rest. */
    private HoldResult holdByAnEarlierCustomer(int openSeats) {
        queue.occupyAllButSeats(showtime, people.get(0).id(), openSeats, OPENS);
        AuthenticatedUser first = join(1);
        clock.set(CLOSES);
        allocate();
        return holds.createHold(first, showtime, List.of(availableSeat()), queue.admissionId(showtime, first.id()));
    }

    /** One seat of the occupying fixture hold comes back, as a protected release would leave it. */
    private long releaseOneOccupiedSeat() {
        long seat = jdbc.queryForObject("""
                SELECT max(s.seat_id) FROM show_seat s JOIN seat_hold h ON h.id = s.hold_id
                WHERE s.showtime_id = ? AND h.customer_id = ?""", Long.class, showtime, people.get(0).id());
        jdbc.update("""
                UPDATE show_seat SET status = 'RELEASED', hold_id = NULL, hold_expires_at = NULL
                WHERE showtime_id = ? AND seat_id = ?""", showtime, seat);
        return seat;
    }

    private AuthenticatedUser join(int person) {
        admissions.join(people.get(person), showtime);
        return people.get(person);
    }

    private void allocate() {
        allocator.allocate(queue.queueId(showtime));
    }

    private long availableSeat() {
        return jdbc.queryForObject(
                "SELECT min(seat_id) FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE'", Long.class, showtime);
    }

    private void assertOfferedOnlyTo(AuthenticatedUser customer, long seat) {
        assertThat(jdbc.queryForList(
                "SELECT seat_id || ':' || offer_entry_id FROM show_seat WHERE showtime_id = ? AND status = 'OFFERED'",
                String.class, showtime)).containsExactly(seat + ":" + queue.entryId(showtime, customer.id()));
        assertThat(queue.entryStatus(showtime, customer.id())).isEqualTo("OFFERED");
    }

    private static String sqlState(Throwable error) {
        for (Throwable cause = error; cause != null; cause = cause.getCause()) {
            if (cause instanceof SQLException sql) {
                return sql.getSQLState();
            }
        }
        return null;
    }
}
