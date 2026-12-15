package com.moviebooking.booking;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.httpBasic;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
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
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.RequestPostProcessor;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.moviebooking.MutableClock;
import com.moviebooking.TestClockConfiguration;
import com.moviebooking.TestcontainersConfiguration;
import com.moviebooking.admission.AdmissionService;
import com.moviebooking.booking.CheckoutTransactions.Confirmation;
import com.moviebooking.config.ApiException;
import com.moviebooking.payment.PaymentScenario;
import com.moviebooking.security.AuthenticatedUser;

/**
 * Holds on a protected sale (docs/fairness-model.md §5.2, §6.2): admission required and consumed
 * only with a successful one-seat hold, stored-AVAILABLE seats only, and every lifecycle path that
 * would put a protected seat back to AVAILABLE refused or kept HELD.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import({ TestcontainersConfiguration.class, TestClockConfiguration.class })
class ProtectedHoldIT {

    private static final RequestPostProcessor ALICE = httpBasic("alice", "alice-demo-pass");
    private static final RequestPostProcessor BOB = httpBasic("bob", "bob-demo-pass");
    private static final RequestPostProcessor DALLAS_ADMIN = httpBasic("admin.dallas", "dallas-admin-demo");
    private static final Instant OPENS = TestClockConfiguration.START;
    private static final Instant CLOSES = OPENS.plusSeconds(60);
    private static final Duration ADMISSION_TTL = Duration.ofSeconds(120);
    private static final Duration HOLD_TTL = Duration.ofMinutes(8);

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private MutableClock clock;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private AdmissionService admissionService;

    @Autowired
    private AdmissionAllocator allocator;

    @Autowired
    private ProtectedSaleService protectedSales;

    @Autowired
    private HoldService holdService;

    @Autowired
    private CheckoutTransactions checkout;

    private HoldFixtures db;
    private ProtectedSaleFixtures queue;
    private long showtime;
    private List<Long> seats;
    private AuthenticatedUser alice;
    private AuthenticatedUser bob;

    @BeforeEach
    void setUp() {
        db = new HoldFixtures(jdbcTemplate);
        queue = new ProtectedSaleFixtures(jdbcTemplate);
        db.reset();
        clock.set(OPENS);
        showtime = db.showtimeAt("Starlight Cinemas Downtown");
        seats = db.seatIds(showtime, 4);
        alice = db.principal("alice");
        bob = db.principal("bob");
        protectedSales.protect(showtime, OPENS, Duration.ofSeconds(60));
        admissionService.join(alice, showtime);
        admissionService.join(bob, showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
    }

    @Test
    void aHoldWithoutAValidAdmissionOfThisCustomerIsRefused() throws Exception {
        hold(ALICE, List.of(seats.get(0)), null)
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ADMISSION_REQUIRED"));
        hold(ALICE, List.of(seats.get(0)), UUID.randomUUID())
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ADMISSION_INVALID"));
        hold(ALICE, List.of(seats.get(0)), admission(bob))
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ADMISSION_INVALID"));

        assertThat(db.holdCount()).isZero();
        assertThat(queue.entries(showtime, "ADMITTED")).isEqualTo(2);
    }

    @Test
    void anAdmissionForAnotherShowtimeIsInvalidHere() throws Exception {
        long other = db.showtimeAt("Bayou Picture House");
        protectedSales.protect(other, CLOSES, Duration.ofSeconds(60));
        admissionService.join(alice, other);
        clock.set(CLOSES.plusSeconds(60));
        allocator.allocate(queue.queueId(other));

        hold(ALICE, List.of(seats.get(0)), queue.admissionId(other, alice.id()))
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ADMISSION_INVALID"));
    }

    @Test
    void aProtectedHoldTakesExactlyOneSeatAndConsumesTheAdmissionOnce() throws Exception {
        UUID admission = admission(alice);
        hold(ALICE, List.of(seats.get(0), seats.get(1)), admission)
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("PROTECTED_SALE_ONE_SEAT"));

        UUID holdId = holdId(hold(ALICE, List.of(seats.get(0)), admission).andExpect(status().isCreated()));

        assertThat(queue.entryStatus(showtime, alice.id())).isEqualTo("CONSUMED");
        assertThat(queue.queueEntryOfHold(holdId)).isEqualTo(queue.entryId(showtime, alice.id()));
        assertThat(db.heldSeats(showtime)).containsEntry(seats.get(0), holdId).hasSize(1);
        hold(ALICE, List.of(seats.get(1)), admission)
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("ADMISSION_ALREADY_USED"));
        assertThat(db.holdCount()).isOne();
    }

    @Test
    void aFailedHoldLeavesTheAdmissionUsable() throws Exception {
        hold(BOB, List.of(seats.get(0)), admission(bob)).andExpect(status().isCreated());

        hold(ALICE, List.of(seats.get(0)), admission(alice))
                .andExpect(status().isConflict()).andExpect(jsonPath("$.code").value("SEATS_UNAVAILABLE"));
        assertThat(queue.entryStatus(showtime, alice.id())).isEqualTo("ADMITTED");

        hold(ALICE, List.of(seats.get(1)), admission(alice)).andExpect(status().isCreated());
    }

    @Test
    void aRolledBackHoldTransactionKeepsTheAdmissionAndTheSeat() {
        UUID admission = admission(alice);

        assertThatThrownBy(() -> new TransactionTemplate(transactionManager).executeWithoutResult(tx -> {
            holdService.createHold(alice, showtime, List.of(seats.get(0)), admission);
            throw new IllegalStateException("failure after the hold, in the same transaction");
        })).isInstanceOf(IllegalStateException.class);

        assertThat(queue.entryStatus(showtime, alice.id())).isEqualTo("ADMITTED");
        assertThat(db.seatStatus(showtime, seats.get(0))).isEqualTo("AVAILABLE");
        assertThat(db.holdCount()).isZero();
        assertThat(holdService.createHold(alice, showtime, List.of(seats.get(0)), admission).seatIds())
                .containsExactly(seats.get(0));
    }

    @Test
    void anAdmissionIsUsableUntilItsExpiryExclusive() throws Exception {
        Instant expiry = CLOSES.plus(ADMISSION_TTL);
        clock.set(expiry.minusNanos(1000));
        hold(ALICE, List.of(seats.get(0)), admission(alice)).andExpect(status().isCreated());

        clock.set(expiry);
        hold(BOB, List.of(seats.get(1)), admission(bob))
                .andExpect(status().isForbidden()).andExpect(jsonPath("$.code").value("ADMISSION_EXPIRED"));
        assertThat(db.seatStatus(showtime, seats.get(1))).isEqualTo("AVAILABLE");
    }

    @Test
    void anAdmissionOnAnUnprotectedShowtimeIsRejectedAndFcfsHoldsStillWork() throws Exception {
        long unprotected = db.showtimeAt("Bayou Picture House");
        List<Long> fcfsSeats = db.seatIds(unprotected, 3);

        hold(ALICE, fcfsSeats, admission(alice), unprotected)
                .andExpect(status().isBadRequest()).andExpect(jsonPath("$.code").value("ADMISSION_NOT_APPLICABLE"));
        hold(ALICE, fcfsSeats, null, unprotected).andExpect(status().isCreated())
                .andExpect(jsonPath("$.seatIds.length()").value(3));
    }

    @Test
    void anExpiredProtectedSeatIsNeverClaimableDirectlyEvenWithNobodyWaiting() throws Exception {
        hold(ALICE, List.of(seats.get(0)), admission(alice)).andExpect(status().isCreated());
        clock.set(CLOSES.plus(HOLD_TTL).plusSeconds(1));
        AuthenticatedUser late = db.createCustomers(1).getFirst();
        admissionService.join(late, showtime);
        allocator.allocate(queue.queueId(showtime));
        UUID lateAdmission = queue.admissionId(showtime, late.id());
        assertThat(queue.entries(showtime, "WAITING")).as("nobody else waits").isZero();

        assertThatThrownBy(() -> holdService.createHold(late, showtime, List.of(seats.get(0)), lateAdmission))
                .isInstanceOfSatisfying(ApiException.class, ex -> assertThat(ex.code()).isEqualTo("SEATS_UNAVAILABLE"));
        assertThatThrownBy(() -> holdService.createHold(late, showtime, List.of(seats.get(0)), null))
                .isInstanceOfSatisfying(ApiException.class, ex -> assertThat(ex.code()).isEqualTo("ADMISSION_REQUIRED"));
        mockMvc.perform(get("/api/showtimes/{id}/seats", showtime))
                .andExpect(jsonPath("$.seats[?(@.seatId == " + seats.get(0) + ")].status").value("HELD"));

        assertThat(holdService.createHold(late, showtime, List.of(seats.get(1)), lateAdmission).seatIds())
                .containsExactly(seats.get(1));
    }

    @Test
    void releasingAProtectedHoldIsRefusedAndTheSeatStaysHeld() throws Exception {
        UUID holdId = holdId(hold(ALICE, List.of(seats.get(0)), admission(alice)).andExpect(status().isCreated()));

        mockMvc.perform(delete("/api/holds/{id}", holdId).with(ALICE))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PROTECTED_RELEASE_NOT_SUPPORTED"));

        assertThat(db.holdStatus(holdId)).isEqualTo("ACTIVE");
        assertThat(db.seatStatus(showtime, seats.get(0))).isEqualTo("HELD");
    }

    @Test
    void aCaptureAfterAProtectedHoldExpiredIsVoidedAndTheSeatStaysHeld() throws Exception {
        UUID holdId = holdId(hold(ALICE, List.of(seats.get(0)), admission(alice)).andExpect(status().isCreated()));
        UUID attempt = checkout.startAttempt(alice, holdId, "late-capture", PaymentScenario.SUCCESS).attempt().id();
        clock.set(CLOSES.plus(HOLD_TTL));

        Confirmation confirmation = checkout.confirmCaptured(attempt);

        assertThat(confirmation.mustVoid()).isTrue();
        assertThat(db.holdStatus(holdId)).isEqualTo("EXPIRED");
        assertThat(db.seatStatus(showtime, seats.get(0))).as("not reset to AVAILABLE").isEqualTo("HELD");
        assertThat(db.count("booking")).isZero();
        AuthenticatedUser late = db.createCustomers(1).getFirst();
        admissionService.join(late, showtime);
        allocator.allocate(queue.queueId(showtime));
        UUID lateAdmission = queue.admissionId(showtime, late.id());
        assertThatThrownBy(() -> holdService.createHold(late, showtime, List.of(seats.get(0)), lateAdmission))
                .isInstanceOfSatisfying(ApiException.class, ex -> assertThat(ex.code()).isEqualTo("SEATS_UNAVAILABLE"));
    }

    @Test
    void cancellingAProtectedShowtimeIsRefused() throws Exception {
        mockMvc.perform(post("/api/admin/showtimes/{id}/cancel", showtime).with(DALLAS_ADMIN))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("PROTECTED_SHOWTIME_CANCELLATION_NOT_SUPPORTED"));
        assertThat(db.showtimeStatus(showtime)).isEqualTo("SCHEDULED");
    }

    private UUID admission(AuthenticatedUser customer) {
        return queue.admissionId(showtime, customer.id());
    }

    private ResultActions hold(RequestPostProcessor user, List<Long> seatIds, UUID admissionId) throws Exception {
        return hold(user, seatIds, admissionId, showtime);
    }

    private ResultActions hold(RequestPostProcessor user, List<Long> seatIds, UUID admissionId, long showtimeId)
            throws Exception {
        String body = objectMapper.writeValueAsString(admissionId == null
                ? Map.of("seatIds", seatIds)
                : Map.of("seatIds", seatIds, "admissionId", admissionId));
        return mockMvc.perform(post("/api/showtimes/{id}/holds", showtimeId).with(user)
                .contentType(MediaType.APPLICATION_JSON).content(body));
    }

    private UUID holdId(ResultActions result) throws Exception {
        JsonNode json = objectMapper.readTree(result.andReturn().getResponse().getContentAsString());
        return UUID.fromString(json.get("holdId").asText());
    }
}
