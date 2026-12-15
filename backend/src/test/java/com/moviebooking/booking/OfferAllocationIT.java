package com.moviebooking.booking;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.httpBasic;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.RequestPostProcessor;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import com.moviebooking.MutableClock;
import com.moviebooking.TestClockConfiguration;
import com.moviebooking.TestcontainersConfiguration;
import com.moviebooking.admission.AdmissionService;
import com.moviebooking.booking.CheckoutTransactions.Confirmation;
import com.moviebooking.config.ApiException;
import com.moviebooking.config.ResourceNotFoundException;
import com.moviebooking.payment.PaymentScenario;
import com.moviebooking.security.AuthenticatedUser;
import com.moviebooking.theater.TheaterService;

/**
 * Exclusive reallocation (fairness model §6): offers follow rank, expire at the 60-second boundary,
 * fall back to an admitted customer only when no seat is AVAILABLE, and return to AVAILABLE only
 * when nobody is eligible. Cancellation follows D21.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import({ TestcontainersConfiguration.class, TestClockConfiguration.class })
class OfferAllocationIT {

    private static final RequestPostProcessor ALICE = httpBasic("alice", "alice-demo-pass");
    private static final RequestPostProcessor DALLAS = httpBasic("admin.dallas", "dallas-admin-demo");
    private static final Instant OPENS = TestClockConfiguration.START;
    private static final Instant CLOSES = OPENS.plusSeconds(60);
    private static final Duration OFFER_TTL = Duration.ofSeconds(60);
    private static final Duration ADMISSION_TTL = Duration.ofSeconds(120);

    @Autowired
    private MockMvc mockMvc;
    @Autowired
    private MutableClock clock;
    @Autowired
    private JdbcTemplate jdbc;
    @Autowired
    private PlatformTransactionManager transactions;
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
    private TheaterService theaters;

    private HoldFixtures db;
    private ProtectedSaleFixtures queue;
    private long showtime;
    private List<Long> seats;

    @BeforeEach
    void setUp() {
        db = new HoldFixtures(jdbc);
        queue = new ProtectedSaleFixtures(jdbc);
        db.reset();
        clock.set(OPENS);
        showtime = db.showtimeAt("Starlight Cinemas Downtown");
        seats = db.seatIds(showtime, 4);
        protectedSales.protect(showtime, OPENS, Duration.ofSeconds(60));
    }

    @Test
    void aReleasedSeatIsOfferedToTheNextWaitingEntryAndCannotBeHeldDirectly() throws Exception {
        AuthenticatedUser alice = db.principal("alice");
        AuthenticatedUser bob = db.principal("bob");
        AuthenticatedUser holder = db.createCustomers(1).getFirst();
        queue.occupyAllButSeats(showtime, holder.id(), 1, OPENS);
        admissions.join(alice, showtime);
        admissions.join(bob, showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        AuthenticatedUser admitted = admitted(alice, bob);
        AuthenticatedUser waiting = admitted == alice ? bob : alice;
        long free = jdbc.queryForObject(
                "SELECT seat_id FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE'", Long.class, showtime);
        UUID holdId = holds.createHold(admitted, showtime, List.of(free), queue.admissionId(showtime, admitted.id()))
                .holdId();
        holds.releaseHold(admitted, holdId);

        assertThat(db.seatStatus(showtime, free)).isEqualTo("RELEASED");
        assertThatThrownBy(() -> holds.createHold(admitted, showtime, List.of(free),
                queue.admissionId(showtime, admitted.id())))
                .isInstanceOfSatisfying(ApiException.class, ex -> assertThat(ex.code()).isEqualTo("ADMISSION_ALREADY_USED"));

        allocator.allocate(queue.queueId(showtime));

        assertThat(db.seatStatus(showtime, free)).isEqualTo("OFFERED");
        assertThat(offerEntry(free)).isEqualTo(queue.entryId(showtime, waiting.id()));
        assertThat(queue.entryStatus(showtime, waiting.id())).isEqualTo("OFFERED");
        assertThat(offerExpiry(free)).isEqualTo(CLOSES.plus(OFFER_TTL));
        mockMvc.perform(get("/api/showtimes/{id}/seats", showtime))
                .andExpect(jsonPath("$.seats[?(@.seatId == " + free + ")].status").value("OFFERED"));
        mockMvc.perform(get("/api/showtimes/{id}/offer", showtime).with(user(waiting)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.seatId").value(free))
                .andExpect(jsonPath("$.expiresAt").value(CLOSES.plus(OFFER_TTL).toString()));
        mockMvc.perform(get("/api/showtimes/{id}/offer", showtime).with(user(admitted)))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/showtimes/{id}/offer", showtime)).andExpect(status().isUnauthorized());

        mockMvc.perform(post("/api/showtimes/{id}/offer", showtime).with(user(waiting)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.seatIds[0]").value(free));
        assertThat(db.seatStatus(showtime, free)).isEqualTo("HELD");
        assertThat(queue.entryStatus(showtime, waiting.id())).isEqualTo("CONSUMED");
        mockMvc.perform(post("/api/showtimes/{id}/offer", showtime).with(user(waiting)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("OFFER_ALREADY_USED"));
    }

    @Test
    void anOfferExpiresAtItsTtlAndPassesToTheNextEntry() {
        List<AuthenticatedUser> people = db.createCustomers(4);
        queue.occupyAllButSeats(showtime, people.get(0).id(), 1, OPENS);
        people.subList(1, 4).forEach(person -> admissions.join(person, showtime));
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        AuthenticatedUser admitted = people.subList(1, 4).stream()
                .filter(person -> queue.entryStatus(showtime, person.id()).equals("ADMITTED")).findFirst().orElseThrow();
        long free = onlyAvailable();
        UUID holdId = holds.createHold(admitted, showtime, List.of(free), queue.admissionId(showtime, admitted.id()))
                .holdId();
        holds.releaseHold(admitted, holdId);
        allocator.allocate(queue.queueId(showtime));
        long offered = offeredSeat();
        long owner = offerEntry(offered);

        clock.set(offerExpiry(offered));
        assertThatThrownBy(() -> offers.accept(customer(owner), showtime))
                .isInstanceOfSatisfying(ApiException.class, ex -> assertThat(ex.code()).isEqualTo("OFFER_EXPIRED"));
        assertThat(db.seatStatus(showtime, offered)).isEqualTo("OFFERED");

        clock.set(offerExpiry(offered).plusMillis(1));
        allocator.allocate(queue.queueId(showtime));

        assertThat(queue.entryStatus(showtime, customerId(owner))).isEqualTo("FORFEITED");
        assertThat(offerEntry(offered)).isNotEqualTo(owner);
    }

    @Test
    void anAdmittedCustomerGetsAFallbackOfferAheadOfALowerRankedWaitingEntry() {
        List<AuthenticatedUser> people = db.createCustomers(3);
        AuthenticatedUser holder = people.get(0);
        AuthenticatedUser first = people.get(1);
        AuthenticatedUser second = people.get(2);
        queue.occupyAllButSeats(showtime, holder.id(), 1, OPENS);
        admissions.join(first, showtime);
        admissions.join(second, showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        AuthenticatedUser admitted = queue.entryStatus(showtime, first.id()).equals("ADMITTED") ? first : second;
        AuthenticatedUser waiting = other(first, second, admitted);
        giveBetterRank(admitted, waiting);
        long free = onlyAvailable();
        jdbc.update("""
                UPDATE show_seat SET status = 'RELEASED', hold_id = NULL, hold_expires_at = NULL
                WHERE showtime_id = ? AND seat_id = ?""", showtime, free);

        allocator.allocate(queue.queueId(showtime));

        assertThat(offerEntry(free)).isEqualTo(queue.entryId(showtime, admitted.id()));
        assertThat(queue.entryStatus(showtime, admitted.id())).isEqualTo("ADMITTED");
        assertThat(queue.entryStatus(showtime, waiting.id())).isEqualTo("WAITING");
    }

    @Test
    void anAdmittedEntryKeepsItsPlaceWhenItsFallbackOfferExpires() {
        List<AuthenticatedUser> people = db.createCustomers(3);
        queue.occupyAllButSeats(showtime, people.get(0).id(), 1, OPENS);
        AuthenticatedUser admitted = people.get(1);
        AuthenticatedUser waiting = people.get(2);
        admissions.join(admitted, showtime);
        admissions.join(waiting, showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        // The draw may rank either customer first. Force the admitted entry to be the one with the
        // live admission, and give the waiting entry the better rank only if the draw did that.
        if (!queue.entryStatus(showtime, admitted.id()).equals("ADMITTED")) {
            AuthenticatedUser swap = admitted;
            admitted = waiting;
            waiting = swap;
        }
        long free = jdbc.queryForObject(
                "SELECT min(seat_id) FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE'", Long.class, showtime);
        Instant offerUntil = CLOSES.plus(OFFER_TTL);
        jdbc.update("""
                UPDATE show_seat SET status = 'OFFERED', offer_entry_id = ?, offer_expires_at = ?
                WHERE showtime_id = ? AND seat_id = ?""",
                queue.entryId(showtime, admitted.id()), OffsetDateTime.ofInstant(offerUntil, ZoneOffset.UTC),
                showtime, free);
        // Make the waiting entry the better rank so the expired offer passes to them.
        giveBetterRank(waiting, admitted);
        clock.set(offerUntil.plusMillis(1));

        allocator.allocate(queue.queueId(showtime));

        assertThat(queue.entryStatus(showtime, admitted.id())).isEqualTo("ADMITTED");
        assertThat(queue.admissionId(showtime, admitted.id())).isNotNull();
        assertThat(offerEntry(free)).isEqualTo(queue.entryId(showtime, waiting.id()));
    }

    @Test
    void aReleasedSeatReturnsToAvailableOnlyWhenNobodyIsEligible() {
        AuthenticatedUser alice = db.principal("alice");
        admissions.join(alice, showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        UUID holdId = holds.createHold(alice, showtime, List.of(seats.get(0)), queue.admissionId(showtime, alice.id()))
                .holdId();
        holds.releaseHold(alice, holdId);
        assertThat(db.seatStatus(showtime, seats.get(0))).isEqualTo("RELEASED");

        allocator.allocate(queue.queueId(showtime));

        assertThat(db.seatStatus(showtime, seats.get(0))).isEqualTo("AVAILABLE");
        AuthenticatedUser next = db.createCustomers(1).getFirst();
        admissions.join(next, showtime);
        allocator.allocate(queue.queueId(showtime));
        assertThat(holds.createHold(next, showtime, List.of(seats.get(0)), queue.admissionId(showtime, next.id()))
                .seatIds()).containsExactly(seats.get(0));
    }

    @Test
    void acceptingAnOfferRollsBackTheHoldTheSeatAndTheEntryTogether() {
        List<AuthenticatedUser> people = db.createCustomers(3);
        queue.occupyAllButSeats(showtime, people.get(0).id(), 1, OPENS);
        admissions.join(people.get(1), showtime);
        admissions.join(people.get(2), showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        AuthenticatedUser admitted = queue.entryStatus(showtime, people.get(1).id()).equals("ADMITTED")
                ? people.get(1) : people.get(2);
        long seat = onlyAvailable();
        UUID holdId = holds.createHold(admitted, showtime, List.of(seat), queue.admissionId(showtime, admitted.id()))
                .holdId();
        holds.releaseHold(admitted, holdId);
        allocator.allocate(queue.queueId(showtime));
        long owner = offerEntry(seat);

        assertThatThrownBy(() -> new TransactionTemplate(transactions).executeWithoutResult(tx -> {
            offers.accept(customer(owner), showtime);
            throw new IllegalStateException("failure after accept");
        })).isInstanceOf(IllegalStateException.class);

        assertThat(db.seatStatus(showtime, seat)).isEqualTo("OFFERED");
        assertThat(offerEntry(seat)).isEqualTo(owner);
        assertThat(queue.entryStatus(showtime, customerId(owner))).isIn("OFFERED", "ADMITTED");
        assertThat(db.seatStatus(showtime, seat)).isEqualTo("OFFERED");
        assertThat(offers.accept(customer(owner), showtime).seatIds()).containsExactly(seat);
    }

    @Test
    void aLateCaptureDoesNotTouchInventoryReassignedByTheAllocator() {
        AuthenticatedUser holder = db.createCustomers(1).getFirst();
        queue.occupyAllButSeats(showtime, holder.id(), 1, OPENS);
        AuthenticatedUser alice = db.principal("alice");
        AuthenticatedUser bob = db.principal("bob");
        admissions.join(alice, showtime);
        admissions.join(bob, showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        AuthenticatedUser admitted = admitted(alice, bob);
        AuthenticatedUser waiting = admitted == alice ? bob : alice;
        long free = jdbc.queryForObject(
                "SELECT seat_id FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE'", Long.class, showtime);
        UUID holdId = holds.createHold(admitted, showtime, List.of(free), queue.admissionId(showtime, admitted.id()))
                .holdId();
        UUID attempt = checkout.startAttempt(admitted, holdId, "late-offer", PaymentScenario.SUCCESS).attempt().id();
        clock.set(CLOSES.plus(Duration.ofMinutes(8)));
        allocator.allocate(queue.queueId(showtime));
        assertThat(offerEntry(free)).isEqualTo(queue.entryId(showtime, waiting.id()));

        Confirmation confirmation = checkout.confirmCaptured(attempt);

        assertThat(confirmation.mustVoid()).isTrue();
        assertThat(db.count("booking")).isZero();
        assertThat(db.holdStatus(holdId)).isEqualTo("EXPIRED");
        assertThat(db.seatStatus(showtime, free)).isEqualTo("OFFERED");
        assertThat(offerEntry(free)).isEqualTo(queue.entryId(showtime, waiting.id()));
    }

    @Test
    void usingAnAdmissionReturnsTheFallbackOfferInTheSameTransaction() {
        AuthenticatedUser alice = db.principal("alice");
        admissions.join(alice, showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        Instant until = CLOSES.plus(OFFER_TTL);
        jdbc.update("""
                UPDATE show_seat SET status = 'OFFERED', offer_entry_id = ?, offer_expires_at = ?
                WHERE showtime_id = ? AND seat_id = ?""",
                queue.entryId(showtime, alice.id()), OffsetDateTime.ofInstant(until, ZoneOffset.UTC), showtime,
                seats.get(0));

        holds.createHold(alice, showtime, List.of(seats.get(1)), queue.admissionId(showtime, alice.id()));

        assertThat(db.seatStatus(showtime, seats.get(1))).isEqualTo("HELD");
        assertThat(db.seatStatus(showtime, seats.get(0))).isEqualTo("RELEASED");
        assertThat(queue.entryStatus(showtime, alice.id())).isEqualTo("CONSUMED");
        assertThatThrownBy(() -> offers.accept(alice, showtime))
                .isInstanceOfSatisfying(ApiException.class, ex -> assertThat(ex.code()).isEqualTo("OFFER_ALREADY_USED"));
    }

    @Test
    void cancellingIsRefusedWhileAnAdmissionOrOfferIsLiveAndProceedsOtherwise() throws Exception {
        AuthenticatedUser alice = db.principal("alice");
        admissions.join(alice, showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));

        mockMvc.perform(post("/api/admin/showtimes/{id}/cancel", showtime).with(DALLAS))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("SHOWTIME_HAS_LIVE_ADMISSIONS"));
        assertThat(db.showtimeStatus(showtime)).isEqualTo("SCHEDULED");

        Instant until = CLOSES.plus(ADMISSION_TTL).plus(OFFER_TTL);
        jdbc.update("""
                UPDATE show_seat SET status = 'OFFERED', offer_entry_id = ?, offer_expires_at = ?
                WHERE showtime_id = ? AND seat_id = ?""",
                queue.entryId(showtime, alice.id()), OffsetDateTime.ofInstant(until, ZoneOffset.UTC), showtime,
                seats.get(0));
        clock.set(CLOSES.plus(ADMISSION_TTL));
        mockMvc.perform(post("/api/admin/showtimes/{id}/cancel", showtime).with(DALLAS))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("SHOWTIME_HAS_LIVE_OFFERS"));
        assertThat(db.seatStatus(showtime, seats.get(0))).isEqualTo("OFFERED");

        clock.set(until);
        mockMvc.perform(post("/api/admin/showtimes/{id}/cancel", showtime).with(DALLAS))
                .andExpect(status().isOk());
        assertThat(db.showtimeStatus(showtime)).isEqualTo("CANCELLED");
        assertThat(queue.queueStatus(showtime)).isEqualTo("CLOSED");
        assertThat(queue.entryStatus(showtime, alice.id())).isEqualTo("FORFEITED");
        assertThat(db.seatStatus(showtime, seats.get(0))).isEqualTo("AVAILABLE");
    }

    @Test
    void aWaitingQueueWithNothingLiveCanBeCancelled() throws Exception {
        admissions.join(db.principal("alice"), showtime);

        mockMvc.perform(post("/api/admin/showtimes/{id}/cancel", showtime).with(DALLAS))
                .andExpect(status().isOk());

        assertThat(queue.entryStatus(showtime, db.userId("alice"))).isEqualTo("CLOSED");
        assertThat(queue.queueStatus(showtime)).isEqualTo("CLOSED");
        assertThat(db.showtimeStatus(showtime)).isEqualTo("CANCELLED");
    }

    @Test
    void protectedUnavailableSeatsCountAsHeldOnTheAdminScheduleAndAreNotAvailableOnTheMap() {
        AuthenticatedUser alice = db.principal("alice");
        admissions.join(alice, showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        UUID holdId = holds.createHold(alice, showtime, List.of(seats.get(0)),
                queue.admissionId(showtime, alice.id())).holdId();
        holds.releaseHold(alice, holdId);
        assertThat(db.seatStatus(showtime, seats.get(0))).isEqualTo("RELEASED");
        long theaterId = jdbc.queryForObject("""
                SELECT t.id FROM showtime st
                JOIN screen sc ON sc.id = st.screen_id JOIN theater t ON t.id = sc.theater_id
                WHERE st.id = ?""", Long.class, showtime);
        LocalDate showDate = jdbc.queryForObject("""
                SELECT (st.starts_at AT TIME ZONE c.time_zone)::date
                FROM showtime st
                JOIN screen sc ON sc.id = st.screen_id
                JOIN theater t ON t.id = sc.theater_id
                JOIN city c ON c.id = t.city_id
                WHERE st.id = ?""", LocalDate.class, showtime);
        var schedule = theaters.getSchedule(theaterId, showDate);
        int held = schedule.showtimes().stream().filter(row -> row.showtimeId() == showtime).findFirst().orElseThrow()
                .heldSeats();
        long unavailable = jdbc.queryForObject("""
                SELECT count(*) FROM show_seat WHERE showtime_id = ? AND status <> 'AVAILABLE'""", Long.class, showtime);

        assertThat(held).isEqualTo((int) unavailable);
    }

    private long onlyAvailable() {
        return jdbc.queryForObject(
                "SELECT seat_id FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE' ORDER BY seat_id",
                Long.class, showtime);
    }

    /** Gives {@code better} the smaller rank so the allocator offers to them first. */
    private void giveBetterRank(AuthenticatedUser better, AuthenticatedUser worse) {
        int betterRank = queue.rank(showtime, better.id());
        int worseRank = queue.rank(showtime, worse.id());
        if (betterRank < worseRank) {
            return;
        }
        jdbc.update("UPDATE queue_entry SET rank = 100000 WHERE showtime_id = ? AND customer_id = ?",
                showtime, better.id());
        jdbc.update("UPDATE queue_entry SET rank = ? WHERE showtime_id = ? AND customer_id = ?",
                betterRank, showtime, worse.id());
        jdbc.update("UPDATE queue_entry SET rank = ? WHERE showtime_id = ? AND customer_id = ?",
                worseRank, showtime, better.id());
    }

    private AuthenticatedUser admitted(AuthenticatedUser a, AuthenticatedUser b) {
        return queue.entryStatus(showtime, a.id()).equals("ADMITTED") ? a : b;
    }

    private static AuthenticatedUser other(AuthenticatedUser a, AuthenticatedUser b, AuthenticatedUser chosen) {
        return chosen == a ? b : a;
    }

    private long offeredSeat() {
        return jdbc.queryForObject("SELECT seat_id FROM show_seat WHERE showtime_id = ? AND status = 'OFFERED'",
                Long.class, showtime);
    }

    private long offerEntry(long seatId) {
        return jdbc.queryForObject(
                "SELECT offer_entry_id FROM show_seat WHERE showtime_id = ? AND seat_id = ?", Long.class, showtime,
                seatId);
    }

    private Instant offerExpiry(long seatId) {
        return jdbc.queryForObject(
                "SELECT offer_expires_at FROM show_seat WHERE showtime_id = ? AND seat_id = ?", Instant.class,
                showtime, seatId);
    }

    private long customerId(long entryId) {
        return jdbc.queryForObject("SELECT customer_id FROM queue_entry WHERE id = ?", Long.class, entryId);
    }

    private AuthenticatedUser customer(long entryId) {
        String username = jdbc.queryForObject("SELECT username FROM app_user WHERE id = ?", String.class,
                customerId(entryId));
        return db.principal(username);
    }

    private static RequestPostProcessor user(AuthenticatedUser customer) {
        return switch (customer.getUsername()) {
            case "alice" -> ALICE;
            case "bob" -> httpBasic("bob", "bob-demo-pass");
            default -> throw new IllegalStateException(customer.getUsername());
        };
    }
}
