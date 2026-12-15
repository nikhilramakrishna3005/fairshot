package com.moviebooking.booking;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.SQLException;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.jdbc.core.JdbcTemplate;

import com.moviebooking.MutableClock;
import com.moviebooking.TestClockConfiguration;
import com.moviebooking.TestcontainersConfiguration;
import com.moviebooking.admission.AdmissionService;
import com.moviebooking.admission.AdmissionService.JoinResult;
import com.moviebooking.config.ApiException;
import com.moviebooking.security.AuthenticatedUser;

/**
 * Races on a protected sale, started together with a latch. Losers may only see a documented
 * business conflict or a bounded lock wait (55P03); a deadlock (40P01) or any other error fails.
 */
@SpringBootTest
@Import({ TestcontainersConfiguration.class, TestClockConfiguration.class })
class ProtectedConcurrencyIT {

    private static final Instant OPENS = TestClockConfiguration.START;
    private static final Instant CLOSES = OPENS.plusSeconds(60);
    private static final String LOCK_NOT_AVAILABLE = "55P03";

    @Autowired
    private MutableClock clock;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private AdmissionService admissionService;

    @Autowired
    private AdmissionAllocator allocator;

    @Autowired
    private ProtectedSaleService protectedSales;

    @Autowired
    private HoldService holdService;

    private HoldFixtures db;
    private ProtectedSaleFixtures queue;
    private long showtime;

    @BeforeEach
    void setUp() {
        db = new HoldFixtures(jdbcTemplate);
        queue = new ProtectedSaleFixtures(jdbcTemplate);
        db.reset();
        clock.set(OPENS);
        showtime = db.showtimes(1).getFirst();
        protectedSales.protect(showtime, OPENS, Duration.ofSeconds(60));
    }

    @AfterEach
    void tearDown() {
        db.reset();
    }

    @Test
    void concurrentJoinsByOneCustomerCreateOneEntry() throws Exception {
        AuthenticatedUser alice = db.principal("alice");

        List<Outcome<JoinResult>> outcomes = runTogether(10, i -> () -> admissionService.join(alice, showtime));

        assertOnlyExpectedFailures(outcomes);
        assertThat(successes(outcomes)).filteredOn(JoinResult::created).hasSize(1);
        assertThat(queue.entries(showtime, "WAITING")).isOne();
    }

    @Test
    void concurrentAllocationPassesNeverExceedTheCapOrReuseAnAdmission() throws Exception {
        db.createCustomers(25).forEach(c -> admissionService.join(c, showtime));
        clock.set(CLOSES);

        List<Outcome<Object>> outcomes = runTogether(6, i -> () -> allocator.allocate(queue.queueId(showtime)));

        assertOnlyExpectedFailures(outcomes);
        assertThat(queue.queueStatus(showtime)).isEqualTo("DRAWN");
        assertThat(queue.ranks(showtime)).containsExactlyElementsOf(
                java.util.stream.IntStream.rangeClosed(1, 25).boxed().toList());
        assertThat(queue.entries(showtime, "ADMITTED")).isEqualTo(10);
        assertThat(queue.distinctAdmissionIds(showtime)).isEqualTo(10);
    }

    @Test
    void concurrentUsesOfOneAdmissionCreateExactlyOneHold() throws Exception {
        AuthenticatedUser alice = db.principal("alice");
        admissionService.join(alice, showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        UUID admission = queue.admissionId(showtime, alice.id());
        List<Long> seats = db.seatIds(showtime, 8);

        List<Outcome<Object>> outcomes = runTogether(8,
                i -> () -> holdService.createHold(alice, showtime, List.of(seats.get(i)), admission));

        assertOnlyExpectedFailures(outcomes);
        assertThat(successes(outcomes)).hasSize(1);
        assertThat(db.holdCount()).isOne();
        assertThat(db.heldSeats(showtime)).hasSize(1);
        assertThat(queue.entryStatus(showtime, alice.id())).isEqualTo("CONSUMED");
    }

    @Test
    void admittedCustomersRacingForOneSeatLeaveOneWinnerAndTheOthersKeepTheirAdmissions() throws Exception {
        List<AuthenticatedUser> customers = db.createCustomers(8);
        customers.forEach(c -> admissionService.join(c, showtime));
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        long seat = db.seatIds(showtime, 1).getFirst();

        List<Outcome<Object>> outcomes = runTogether(8, i -> () -> holdService.createHold(customers.get(i), showtime,
                List.of(seat), queue.admissionId(showtime, customers.get(i).id())));

        assertOnlyExpectedFailures(outcomes);
        assertThat(successes(outcomes)).hasSize(1);
        assertThat(db.heldSeats(showtime)).hasSize(1);
        assertThat(queue.entries(showtime, "CONSUMED")).isOne();
        assertThat(queue.entries(showtime, "ADMITTED")).isEqualTo(7);
    }

    @Test
    void allocationRacingHoldsKeepsOutstandingAdmissionsBackedByAvailableSeats() throws Exception {
        List<AuthenticatedUser> customers = db.createCustomers(16);
        customers.subList(0, 15).forEach(c -> admissionService.join(c, showtime));
        queue.occupyAllButSeats(showtime, customers.get(15).id(), 6, OPENS);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        List<AuthenticatedUser> admitted = customers.subList(0, 15).stream()
                .filter(c -> queue.entryStatus(showtime, c.id()).equals("ADMITTED")).toList();
        List<Long> free = jdbcTemplate.queryForList(
                "SELECT seat_id FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE' ORDER BY seat_id",
                Long.class, showtime);
        assertThat(admitted).hasSize(6);

        List<Outcome<Object>> outcomes = runTogether(12, i -> i % 2 == 0
                ? () -> holdService.createHold(admitted.get(i / 2), showtime, List.of(free.get(i / 2)),
                        queue.admissionId(showtime, admitted.get(i / 2).id()))
                : () -> allocator.allocate(queue.queueId(showtime)));

        assertOnlyExpectedFailures(outcomes);
        assertThat(queue.entries(showtime, "ADMITTED")).isLessThanOrEqualTo(queue.availableSeats(showtime));
    }

    private interface TaskFactory<T> {
        Callable<T> task(int index);
    }

    private record Outcome<T>(T result, Exception error) {
    }

    @SuppressWarnings("unchecked")
    private static <T> List<Outcome<T>> runTogether(int threads, TaskFactory<? extends T> factory) throws Exception {
        ExecutorService executor = Executors.newFixedThreadPool(threads);
        CountDownLatch ready = new CountDownLatch(threads);
        CountDownLatch start = new CountDownLatch(1);
        try {
            List<Future<Outcome<T>>> futures = new ArrayList<>();
            for (int i = 0; i < threads; i++) {
                Callable<? extends T> task = factory.task(i);
                futures.add(executor.submit(() -> {
                    ready.countDown();
                    start.await(30, TimeUnit.SECONDS);
                    try {
                        return new Outcome<>((T) task.call(), null);
                    } catch (Exception ex) {
                        return new Outcome<>(null, ex);
                    }
                }));
            }
            assertThat(ready.await(30, TimeUnit.SECONDS)).isTrue();
            start.countDown();
            List<Outcome<T>> outcomes = new ArrayList<>();
            for (Future<Outcome<T>> future : futures) {
                outcomes.add(future.get(60, TimeUnit.SECONDS));
            }
            return outcomes;
        } finally {
            executor.shutdownNow();
        }
    }

    private static <T> List<T> successes(List<Outcome<T>> outcomes) {
        return outcomes.stream().filter(o -> o.error() == null).map(Outcome::result).toList();
    }

    private static void assertOnlyExpectedFailures(List<? extends Outcome<?>> outcomes) {
        for (Outcome<?> outcome : outcomes) {
            Exception error = outcome.error();
            if (error == null) {
                continue;
            }
            if (error instanceof ApiException api) {
                assertThat(api.code()).isIn("ADMISSION_ALREADY_USED", "SEATS_UNAVAILABLE", "ACTIVE_HOLD_EXISTS");
            } else {
                assertThat(error).isInstanceOf(PessimisticLockingFailureException.class);
                assertThat(sqlState(error)).isEqualTo(LOCK_NOT_AVAILABLE);
            }
        }
    }

    private static String sqlState(Throwable error) {
        for (Throwable t = error; t != null; t = t.getCause()) {
            if (t instanceof SQLException sql) {
                return sql.getSQLState();
            }
        }
        return null;
    }
}
