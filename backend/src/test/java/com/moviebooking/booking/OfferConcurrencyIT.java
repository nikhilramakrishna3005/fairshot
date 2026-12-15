package com.moviebooking.booking;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.SQLException;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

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
import com.moviebooking.booking.HoldService.HoldResult;
import com.moviebooking.config.ApiException;
import com.moviebooking.payment.PaymentScenario;
import com.moviebooking.security.AuthenticatedUser;

/**
 * Lock-order races for protected release and exclusive offers (fairness model §7.3). A deadlock
 * (40P01) fails the test. Named tests are the ones the fairness model cites.
 */
@SpringBootTest
@Import({ TestcontainersConfiguration.class, TestClockConfiguration.class })
class OfferConcurrencyIT {

    private static final Instant OPENS = TestClockConfiguration.START;
    private static final Instant CLOSES = OPENS.plusSeconds(60);
    private static final String LOCK_NOT_AVAILABLE = "55P03";
    private static final String DEADLOCK = "40P01";

    @Autowired
    private MutableClock clock;
    @Autowired
    private JdbcTemplate jdbc;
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
    private CheckoutTransactions checkout;
    @Autowired
    private ShowtimeCancellationService cancellation;

    private HoldFixtures db;
    private ProtectedSaleFixtures queue;
    private long showtime;

    @BeforeEach
    void setUp() {
        db = new HoldFixtures(jdbc);
        queue = new ProtectedSaleFixtures(jdbc);
        db.reset();
        clock.set(OPENS);
        showtime = db.showtimeAt("Starlight Cinemas Downtown");
        protectedSales.protect(showtime, OPENS, Duration.ofSeconds(60));
    }

    @Test
    void admittedCustomersCannotTakeAReleasedSeatFromItsOfferOwner() throws Exception {
        List<AuthenticatedUser> people = db.createCustomers(4);
        queue.occupyAllButSeats(showtime, people.get(0).id(), 2, OPENS);
        people.subList(1, 4).forEach(person -> admissions.join(person, showtime));
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        List<AuthenticatedUser> admitted = people.subList(1, 4).stream()
                .filter(person -> queue.entryStatus(showtime, person.id()).equals("ADMITTED")).toList();
        AuthenticatedUser waiting = people.subList(1, 4).stream()
                .filter(person -> queue.entryStatus(showtime, person.id()).equals("WAITING")).findFirst().orElseThrow();
        long free = jdbc.queryForObject(
                "SELECT min(seat_id) FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE'", Long.class, showtime);
        UUID holdId = holds.createHold(admitted.get(0), showtime, List.of(free),
                queue.admissionId(showtime, admitted.get(0).id())).holdId();
        holds.releaseHold(admitted.get(0), holdId);
        allocator.allocate(queue.queueId(showtime));
        assertThat(db.seatStatus(showtime, free)).isEqualTo("OFFERED");
        assertThat(offerEntry(free)).isEqualTo(queue.entryId(showtime, waiting.id()));

        AuthenticatedUser sniper = admitted.get(1);
        List<Outcome<HoldResult>> raced = runTogether(6, i -> () -> holds.createHold(sniper, showtime, List.of(free),
                queue.admissionId(showtime, sniper.id())));
        assertOnlyExpectedFailures(raced);
        assertThat(successes(raced)).isEmpty();
        assertThat(db.seatStatus(showtime, free)).isEqualTo("OFFERED");

        assertThat(offers.accept(waiting, showtime).seatIds()).containsExactly(free);
        assertThat(db.heldSeats(showtime)).containsKey(free);
    }

    @Test
    void oneOfferCanBeAcceptedOnlyOnce() throws Exception {
        long seat = offeredToWaiting();
        AuthenticatedUser owner = customer(offerEntry(seat));

        List<Outcome<HoldResult>> raced = runTogether(8, i -> () -> offers.accept(owner, showtime));

        assertOnlyExpectedFailures(raced);
        assertThat(successes(raced)).hasSize(1);
        assertThat(db.seatStatus(showtime, seat)).isEqualTo("HELD");
        assertThat(db.heldSeats(showtime)).containsKey(seat);
    }

    @Test
    void anAdmissionAndAFallbackOfferCannotBothBeUsed() throws Exception {
        AuthenticatedUser alice = db.principal("alice");
        admissions.join(alice, showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        long offered = db.seatIds(showtime, 1).get(0);
        long other = db.seatIds(showtime, 2).get(1);
        jdbc.update("""
                UPDATE show_seat SET status = 'OFFERED', offer_entry_id = ?, offer_expires_at = ?
                WHERE showtime_id = ? AND seat_id = ?""",
                queue.entryId(showtime, alice.id()), OffsetDateTime.ofInstant(CLOSES.plusSeconds(60), ZoneOffset.UTC),
                showtime, offered);

        List<Outcome<HoldResult>> raced = runTogether(2, i -> i == 0
                ? () -> holds.createHold(alice, showtime, List.of(other), queue.admissionId(showtime, alice.id()))
                : () -> offers.accept(alice, showtime));

        assertOnlyExpectedFailures(raced);
        assertThat(successes(raced)).hasSize(1);
        assertThat(queue.entryStatus(showtime, alice.id())).isEqualTo("CONSUMED");
        assertThat(db.heldSeats(showtime)).hasSize(1);
        long held = db.heldSeats(showtime).keySet().iterator().next();
        if (held == other) {
            assertThat(db.seatStatus(showtime, offered)).isEqualTo("RELEASED");
        } else {
            assertThat(held).isEqualTo(offered);
            assertThat(db.seatStatus(showtime, other)).isEqualTo("AVAILABLE");
        }
    }

    @Test
    void concurrentAllocatorsOfferAReleasedSeatOnce() throws Exception {
        long seat = releasedSeatWithSomeoneWaiting();

        List<Outcome<Object>> raced = runTogether(4, i -> () -> allocator.allocate(queue.queueId(showtime)));

        assertOnlyExpectedFailures(raced);
        assertThat(db.seatStatus(showtime, seat)).isEqualTo("OFFERED");
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM show_seat WHERE showtime_id = ? AND status = 'OFFERED'", Long.class, showtime))
                .isEqualTo(1);
        assertProtectedInvariants(seat);
    }

    /** C1: release never locks the queue; racing the allocator must not deadlock or double-offer. */
    @Test
    void releasingAProtectedHoldRacesTheAllocatorWithoutLosingTheSeat() throws Exception {
        List<AuthenticatedUser> people = db.createCustomers(3);
        queue.occupyAllButSeats(showtime, people.get(0).id(), 1, OPENS);
        admissions.join(people.get(1), showtime);
        admissions.join(people.get(2), showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        AuthenticatedUser admitted = queue.entryStatus(showtime, people.get(1).id()).equals("ADMITTED")
                ? people.get(1) : people.get(2);
        long seat = jdbc.queryForObject(
                "SELECT min(seat_id) FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE'", Long.class, showtime);
        UUID holdId = holds.createHold(admitted, showtime, List.of(seat), queue.admissionId(showtime, admitted.id()))
                .holdId();

        List<Outcome<Object>> raced = runTogether(2, i -> i == 0
                ? () -> {
                    holds.releaseHold(admitted, holdId);
                    return "released";
                }
                : () -> allocator.allocate(queue.queueId(showtime)));

        assertOnlyExpectedFailures(raced);
        assertThat(db.holdStatus(holdId)).isEqualTo("RELEASED");
        assertThat(queue.entryStatus(showtime, admitted.id())).isEqualTo("CONSUMED");
        assertThat(db.seatStatus(showtime, seat)).isIn("RELEASED", "OFFERED");
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE' AND seat_id = ?",
                Long.class, showtime, seat)).isZero();
        if ("OFFERED".equals(db.seatStatus(showtime, seat))) {
            assertThat(offerEntry(seat)).isNotEqualTo(queue.entryId(showtime, admitted.id()));
        }
        assertProtectedInvariants(seat);
    }

    /**
     * C6: TX3 never writes queue rows. Racing a late void against an entry-consuming accept must
     * leave exactly one owner for the seat and never book it for the expired hold.
     */
    @Test
    void aLateCaptureRacesOfferAcceptanceWithoutBookingOrCorruptEntries() throws Exception {
        List<AuthenticatedUser> people = db.createCustomers(3);
        queue.occupyAllButSeats(showtime, people.get(0).id(), 1, OPENS);
        admissions.join(people.get(1), showtime);
        admissions.join(people.get(2), showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        AuthenticatedUser admitted = queue.entryStatus(showtime, people.get(1).id()).equals("ADMITTED")
                ? people.get(1) : people.get(2);
        AuthenticatedUser waiting = admitted == people.get(1) ? people.get(2) : people.get(1);
        long seat = jdbc.queryForObject(
                "SELECT min(seat_id) FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE'", Long.class, showtime);
        UUID holdId = holds.createHold(admitted, showtime, List.of(seat), queue.admissionId(showtime, admitted.id()))
                .holdId();
        UUID attempt = checkout.startAttempt(admitted, holdId, "race-accept", PaymentScenario.SUCCESS).attempt().id();
        clock.set(CLOSES.plus(Duration.ofMinutes(8)));
        allocator.allocate(queue.queueId(showtime));
        assertThat(db.seatStatus(showtime, seat)).isEqualTo("OFFERED");
        assertThat(offerEntry(seat)).isEqualTo(queue.entryId(showtime, waiting.id()));

        List<Outcome<Object>> raced = runTogether(2, i -> i == 0
                ? () -> checkout.confirmCaptured(attempt)
                : () -> offers.accept(waiting, showtime));

        assertOnlyExpectedFailures(raced);
        assertThat(db.count("booking")).isZero();
        assertThat(db.holdStatus(holdId)).isEqualTo("EXPIRED");
        assertThat(queue.entryStatus(showtime, admitted.id())).isEqualTo("CONSUMED");
        assertThat(successes(raced).stream().filter(result -> result instanceof HoldResult).count()).isEqualTo(1);
        assertThat(db.seatStatus(showtime, seat)).isEqualTo("HELD");
        assertThat(queue.entryStatus(showtime, waiting.id())).isEqualTo("CONSUMED");
        assertThat(jdbc.queryForObject("SELECT status FROM queue_entry WHERE showtime_id = ? AND customer_id = ?",
                String.class, showtime, admitted.id())).isEqualTo("CONSUMED");
        assertProtectedInvariants(seat);
    }

    /** C7: the allocator and offer acceptance serialize on the queue/entry without deadlocking. */
    @Test
    void theAllocatorRacesOfferAcceptanceWithoutDoubleOffers() throws Exception {
        long seat = offeredToWaiting();
        AuthenticatedUser owner = customer(offerEntry(seat));
        long queueId = queue.queueId(showtime);

        List<Outcome<Object>> raced = runTogether(2, i -> i == 0
                ? () -> offers.accept(owner, showtime)
                : () -> allocator.allocate(queueId));

        assertOnlyExpectedFailures(raced);
        assertThat(successes(raced).stream().filter(result -> result instanceof HoldResult).count()).isEqualTo(1);
        assertThat(db.seatStatus(showtime, seat)).isEqualTo("HELD");
        assertThat(db.heldSeats(showtime)).containsKey(seat);
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM show_seat WHERE showtime_id = ? AND status = 'OFFERED'", Long.class, showtime))
                .isZero();
        assertThat(queue.entryStatus(showtime, owner.id())).isEqualTo("CONSUMED");
        assertProtectedInvariants(seat);
    }

    /**
     * C7: consuming an admission that still owns a fallback offer races the allocator, which may
     * try to pass that offer on. Exactly one of the admission seat or the offered seat ends held.
     */
    @Test
    void theAllocatorRacesAdmissionConsumptionWhenAFallbackOfferExists() throws Exception {
        AuthenticatedUser alice = db.principal("alice");
        admissions.join(alice, showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        long offered = db.seatIds(showtime, 2).get(0);
        long available = db.seatIds(showtime, 2).get(1);
        jdbc.update("""
                UPDATE show_seat SET status = 'OFFERED', offer_entry_id = ?, offer_expires_at = ?
                WHERE showtime_id = ? AND seat_id = ?""",
                queue.entryId(showtime, alice.id()), OffsetDateTime.ofInstant(CLOSES.plusSeconds(60), ZoneOffset.UTC),
                showtime, offered);
        UUID admission = queue.admissionId(showtime, alice.id());
        long queueId = queue.queueId(showtime);

        List<Outcome<Object>> raced = runTogether(2, i -> i == 0
                ? () -> holds.createHold(alice, showtime, List.of(available), admission)
                : () -> allocator.allocate(queueId));

        assertOnlyExpectedFailures(raced);
        assertThat(queue.entryStatus(showtime, alice.id())).isEqualTo("CONSUMED");
        assertThat(db.heldSeats(showtime)).hasSize(1);
        assertThat(db.heldSeats(showtime)).containsKey(available);
        assertThat(db.seatStatus(showtime, offered)).isIn("RELEASED", "OFFERED", "AVAILABLE");
        if ("OFFERED".equals(db.seatStatus(showtime, offered))) {
            assertThat(offerEntry(offered)).isNotEqualTo(queue.entryId(showtime, alice.id()));
        }
        assertProtectedInvariants(available);
        assertProtectedInvariants(offered);
    }

    @Test
    void aLateCaptureRacesReallocationWithoutBookingTheSeat() throws Exception {
        List<AuthenticatedUser> people = db.createCustomers(3);
        queue.occupyAllButSeats(showtime, people.get(0).id(), 1, OPENS);
        admissions.join(people.get(1), showtime);
        admissions.join(people.get(2), showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        AuthenticatedUser admitted = queue.entryStatus(showtime, people.get(1).id()).equals("ADMITTED")
                ? people.get(1) : people.get(2);
        long seat = jdbc.queryForObject(
                "SELECT min(seat_id) FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE'", Long.class, showtime);
        UUID holdId = holds.createHold(admitted, showtime, List.of(seat), queue.admissionId(showtime, admitted.id()))
                .holdId();
        UUID attempt = checkout.startAttempt(admitted, holdId, "race-late", PaymentScenario.SUCCESS).attempt().id();
        clock.set(CLOSES.plus(Duration.ofMinutes(8)));

        List<Outcome<Object>> raced = runTogether(2, i -> i == 0
                ? () -> checkout.confirmCaptured(attempt)
                : () -> allocator.allocate(queue.queueId(showtime)));

        assertOnlyExpectedFailures(raced);
        assertThat(db.count("booking")).isZero();
        assertThat(db.holdStatus(holdId)).isEqualTo("EXPIRED");
        assertThat(db.seatStatus(showtime, seat)).isIn("RELEASED", "OFFERED");
        if ("OFFERED".equals(db.seatStatus(showtime, seat))) {
            assertThat(offerEntry(seat)).isNotEqualTo(queue.entryId(showtime, admitted.id()));
        }
        assertProtectedInvariants(seat);
    }

    @Test
    void cancellationAndAcceptanceDoNotDeadlock() throws Exception {
        long seat = offeredToWaiting();
        AuthenticatedUser owner = customer(offerEntry(seat));

        List<Outcome<Object>> raced = runTogether(2, i -> i == 0
                ? () -> offers.accept(owner, showtime)
                : () -> cancellation.cancel(showtime));

        assertOnlyExpectedFailures(raced);
        assertThat(successes(raced).stream().filter(result -> result instanceof HoldService.HoldResult).count()).isEqualTo(1);
        assertThat(db.showtimeStatus(showtime)).isEqualTo("SCHEDULED");
        assertThat(db.seatStatus(showtime, seat)).isEqualTo("HELD");
    }

    private long offeredToWaiting() {
        return releaseAndAllocate();
    }

    private long releasedSeatWithSomeoneWaiting() {
        List<AuthenticatedUser> people = db.createCustomers(3);
        queue.occupyAllButSeats(showtime, people.get(0).id(), 1, OPENS);
        admissions.join(people.get(1), showtime);
        admissions.join(people.get(2), showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        AuthenticatedUser admitted = queue.entryStatus(showtime, people.get(1).id()).equals("ADMITTED")
                ? people.get(1) : people.get(2);
        long seat = jdbc.queryForObject(
                "SELECT min(seat_id) FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE'", Long.class, showtime);
        UUID holdId = holds.createHold(admitted, showtime, List.of(seat), queue.admissionId(showtime, admitted.id()))
                .holdId();
        holds.releaseHold(admitted, holdId);
        return seat;
    }

    private long releaseAndAllocate() {
        long seat = releasedSeatWithSomeoneWaiting();
        allocator.allocate(queue.queueId(showtime));
        assertThat(db.seatStatus(showtime, seat)).isEqualTo("OFFERED");
        return seat;
    }

    private long offerEntry(long seatId) {
        return jdbc.queryForObject("SELECT offer_entry_id FROM show_seat WHERE showtime_id = ? AND seat_id = ?",
                Long.class, showtime, seatId);
    }

    private AuthenticatedUser customer(long entryId) {
        String username = jdbc.queryForObject(
                "SELECT u.username FROM app_user u JOIN queue_entry e ON e.customer_id = u.id WHERE e.id = ?",
                String.class, entryId);
        return db.principal(username);
    }

    /**
     * Post-race invariants: no double booking, no RELEASED seat with an owner, no offer whose entry
     * cannot hold one, and no seat that vanished into an impossible status for a protected sale.
     */
    private void assertProtectedInvariants(long seatId) {
        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM booking_seat WHERE showtime_id = ? AND seat_id = ?""", Long.class, showtime, seatId))
                .isLessThanOrEqualTo(1);
        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM show_seat
                WHERE showtime_id = ? AND seat_id = ? AND status = 'RELEASED'
                  AND (hold_id IS NOT NULL OR booking_id IS NOT NULL OR offer_entry_id IS NOT NULL)""",
                Long.class, showtime, seatId)).isZero();
        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM show_seat s
                JOIN queue_entry e ON e.id = s.offer_entry_id
                WHERE s.showtime_id = ? AND s.seat_id = ? AND s.status = 'OFFERED'
                  AND e.status NOT IN ('OFFERED', 'ADMITTED')""", Long.class, showtime, seatId)).isZero();
        assertThat(db.seatStatus(showtime, seatId)).isIn("AVAILABLE", "HELD", "BOOKED", "RELEASED", "OFFERED");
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
        return outcomes.stream().filter(outcome -> outcome.error() == null).map(Outcome::result).toList();
    }

    private static void assertOnlyExpectedFailures(List<? extends Outcome<?>> outcomes) {
        for (Outcome<?> outcome : outcomes) {
            Exception error = outcome.error();
            if (error == null) {
                continue;
            }
            assertThat(sqlState(error)).isNotEqualTo(DEADLOCK);
            if (error instanceof ApiException api) {
                assertThat(api.code()).isIn("ADMISSION_ALREADY_USED", "ADMISSION_REQUIRED", "SEATS_UNAVAILABLE",
                        "ACTIVE_HOLD_EXISTS", "OFFER_ALREADY_USED", "OFFER_EXPIRED", "SHOWTIME_CLOSED",
                        "SHOWTIME_HAS_ACTIVE_HOLDS", "SHOWTIME_HAS_LIVE_OFFERS", "SHOWTIME_HAS_LIVE_ADMISSIONS");
            } else {
                assertThat(error).isInstanceOf(PessimisticLockingFailureException.class);
                assertThat(sqlState(error)).isEqualTo(LOCK_NOT_AVAILABLE);
            }
        }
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
