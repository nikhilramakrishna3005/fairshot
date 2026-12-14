package com.moviebooking.admission;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.httpBasic;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import java.util.UUID;
import java.util.random.RandomGenerator;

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

import com.moviebooking.MutableClock;
import com.moviebooking.TestClockConfiguration;
import com.moviebooking.TestcontainersConfiguration;
import com.moviebooking.booking.AdmissionAllocator;
import com.moviebooking.booking.HoldFixtures;
import com.moviebooking.booking.HoldService;
import com.moviebooking.booking.ProtectedSaleFixtures;
import com.moviebooking.booking.ProtectedSaleService;
import com.moviebooking.security.AuthenticatedUser;

/** Queue registration, the draw and admission issuance, through the API and the allocator. */
@SpringBootTest
@AutoConfigureMockMvc
@Import({ TestcontainersConfiguration.class, TestClockConfiguration.class })
class AdmissionQueueApiIT {

    private static final RequestPostProcessor ALICE = httpBasic("alice", "alice-demo-pass");
    private static final RequestPostProcessor BOB = httpBasic("bob", "bob-demo-pass");
    private static final RequestPostProcessor DALLAS_ADMIN = httpBasic("admin.dallas", "dallas-admin-demo");
    private static final RequestPostProcessor HOUSTON_ADMIN = httpBasic("admin.houston", "houston-admin-demo");
    private static final Instant OPENS = TestClockConfiguration.START;
    private static final Duration WINDOW = Duration.ofSeconds(60);
    private static final Instant CLOSES = OPENS.plus(WINDOW);
    private static final Duration ADMISSION_TTL = Duration.ofSeconds(120);

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private MutableClock clock;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private RandomGenerator random;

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
        showtime = db.showtimeAt("Starlight Cinemas Downtown");
    }

    // --- Protecting a showtime -----------------------------------------------------------------

    @Test
    void assignedAdminProtectsAShowtimeOnceAndOtherAdminsCannot() throws Exception {
        String body = "{\"opensAt\":\"" + OPENS + "\",\"openingWindowSeconds\":60}";
        mockMvc.perform(post("/api/admin/showtimes/{id}/admission-queue", showtime).with(HOUSTON_ADMIN)
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/admin/showtimes/{id}/admission-queue", showtime).with(ALICE)
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/admin/showtimes/{id}/admission-queue", showtime).with(DALLAS_ADMIN)
                        .contentType(MediaType.APPLICATION_JSON).content("{\"opensAt\":\"" + OPENS + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.details.fields[0]").value("openingWindowSeconds"));

        mockMvc.perform(post("/api/admin/showtimes/{id}/admission-queue", showtime).with(DALLAS_ADMIN)
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.showtimeId").value(showtime))
                .andExpect(jsonPath("$.windowClosesAt").value(CLOSES.toString()))
                .andExpect(jsonPath("$.drawCompleted").value(false));
        mockMvc.perform(post("/api/admin/showtimes/{id}/admission-queue", showtime).with(DALLAS_ADMIN)
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("QUEUE_ALREADY_EXISTS"));
        mockMvc.perform(post("/api/admin/showtimes/{id}/admission-queue", 999_999).with(DALLAS_ADMIN)
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isNotFound());
    }

    @Test
    void aShowtimeWithHoldsCannotBecomeProtected() throws Exception {
        holdService.createHold(db.principal("alice"), showtime, db.seatIds(showtime, 1), null);

        mockMvc.perform(post("/api/admin/showtimes/{id}/admission-queue", showtime).with(DALLAS_ADMIN)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"opensAt\":\"" + OPENS + "\",\"openingWindowSeconds\":60}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("SHOWTIME_HAS_HOLDS"));
    }

    // --- Joining ---------------------------------------------------------------------------------

    @Test
    void joiningIsIdempotentPerCustomerAndNeedsACustomer() throws Exception {
        protect(OPENS);
        mockMvc.perform(post("/api/showtimes/{id}/queue", showtime)).andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/showtimes/{id}/queue", showtime).with(DALLAS_ADMIN)).andExpect(status().isForbidden());
        mockMvc.perform(post("/api/showtimes/{id}/queue", db.showtimeAt("Bayou Picture House")).with(ALICE))
                .andExpect(status().isNotFound());

        mockMvc.perform(post("/api/showtimes/{id}/queue", showtime).with(ALICE))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.status").value("WAITING"))
                .andExpect(jsonPath("$.band").value("OPENING"))
                .andExpect(jsonPath("$.rank").doesNotExist())
                .andExpect(jsonPath("$.position").doesNotExist())
                .andExpect(jsonPath("$.drawCompleted").value(false))
                .andExpect(jsonPath("$.admission").doesNotExist());
        clock.advance(Duration.ofSeconds(5));
        mockMvc.perform(post("/api/showtimes/{id}/queue", showtime).with(ALICE))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.joinedAt").value(OPENS.toString()));

        assertThat(queue.entries(showtime, "WAITING")).isOne();
        mockMvc.perform(get("/api/showtimes/{id}/queue", showtime)).andExpect(status().isOk())
                .andExpect(jsonPath("$.opensAt").value(OPENS.toString()));
        mockMvc.perform(get("/api/showtimes/{id}/queue/me", showtime).with(ALICE)).andExpect(status().isOk());
        mockMvc.perform(get("/api/showtimes/{id}/queue/me", showtime).with(BOB)).andExpect(status().isNotFound());
    }

    @Test
    void joiningBeforeTheQueueOpensIsRefused() throws Exception {
        protect(OPENS.plus(Duration.ofMinutes(10)));

        mockMvc.perform(post("/api/showtimes/{id}/queue", showtime).with(ALICE))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("QUEUE_NOT_OPEN"));
    }

    // --- Draw ----------------------------------------------------------------------------------

    @Test
    void noAdmissionOrRankExistsBeforeTheDrawAndTheDrawRanksOpeningEntriesFromTheSeed() {
        protect(OPENS);
        List<AuthenticatedUser> customers = db.createCustomers(12);
        for (AuthenticatedUser customer : customers) {
            admissionService.join(customer, showtime);
            clock.advance(Duration.ofSeconds(4));
        }

        clock.set(CLOSES.minusNanos(1000));
        allocator.allocate(queue.queueId(showtime));
        assertThat(queue.queueStatus(showtime)).isEqualTo("OPEN");
        assertThat(queue.entries(showtime, "WAITING")).isEqualTo(12);
        assertThat(queue.ranks(showtime)).containsOnlyNulls();

        List<Long> entryIds = customers.stream().map(c -> queue.entryId(showtime, c.id())).toList();
        ((Random) random).setSeed(42);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));

        assertThat(queue.queueStatus(showtime)).isEqualTo("DRAWN");
        assertThat(queue.entriesByRank(showtime)).containsExactlyElementsOf(AdmissionDraw.rankOrder(entryIds, new Random(42)));
        assertThat(queue.entriesByRank(showtime)).isNotEqualTo(entryIds);
        assertThat(queue.ranks(showtime)).containsExactly(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12);
    }

    @Test
    void lateArrivalsAreRankedAfterTheDrawInArrivalOrder() {
        protect(OPENS);
        List<AuthenticatedUser> customers = db.createCustomers(6);
        for (int i = 0; i < 3; i++) {
            admissionService.join(customers.get(i), showtime);
        }
        clock.set(CLOSES);
        admissionService.join(customers.get(3), showtime);
        clock.advance(Duration.ofSeconds(1));
        admissionService.join(customers.get(4), showtime);
        assertThat(queue.band(showtime, customers.get(3).id())).isEqualTo("LATE");
        assertThat(queue.rank(showtime, customers.get(3).id())).isNull();

        allocator.allocate(queue.queueId(showtime));
        clock.advance(Duration.ofSeconds(1));
        admissionService.join(customers.get(5), showtime);

        assertThat(queue.rank(showtime, customers.get(3).id())).isEqualTo(4);
        assertThat(queue.rank(showtime, customers.get(4).id())).isEqualTo(5);
        assertThat(queue.rank(showtime, customers.get(5).id())).isEqualTo(6);
        assertThat(customers.subList(0, 3).stream().map(c -> queue.rank(showtime, c.id())))
                .containsExactlyInAnyOrder(1, 2, 3);
    }

    // --- Admission issuance ---------------------------------------------------------------------

    @Test
    void outstandingAdmissionsAreCappedAtTen() {
        protect(OPENS);
        db.createCustomers(15).forEach(c -> admissionService.join(c, showtime));
        clock.set(CLOSES);

        allocator.allocate(queue.queueId(showtime));
        allocator.allocate(queue.queueId(showtime));

        assertThat(queue.entries(showtime, "ADMITTED")).isEqualTo(10);
        assertThat(queue.entries(showtime, "WAITING")).isEqualTo(5);
        assertThat(queue.distinctAdmissionIds(showtime)).isEqualTo(10);
    }

    @Test
    void outstandingAdmissionsAreBoundedByAvailableSeatsCountingThoseOutstanding() {
        protect(OPENS);
        List<AuthenticatedUser> customers = db.createCustomers(9);
        customers.subList(0, 8).forEach(c -> admissionService.join(c, showtime));
        queue.occupyAllButSeats(showtime, customers.get(8).id(), 3, OPENS);
        clock.set(CLOSES);

        allocator.allocate(queue.queueId(showtime));
        assertThat(queue.entries(showtime, "ADMITTED")).isEqualTo(3);

        AuthenticatedUser admitted = customers.subList(0, 8).stream()
                .filter(c -> queue.entryStatus(showtime, c.id()).equals("ADMITTED")).findFirst().orElseThrow();
        List<Long> free = jdbcTemplate.queryForList(
                "SELECT seat_id FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE' ORDER BY seat_id",
                Long.class, showtime);
        holdService.createHold(admitted, showtime, List.of(free.getFirst()), queue.admissionId(showtime, admitted.id()));
        allocator.allocate(queue.queueId(showtime));

        assertThat(queue.availableSeats(showtime)).isEqualTo(2);
        assertThat(queue.entries(showtime, "ADMITTED")).as("2 outstanding for 2 seats: none added").isEqualTo(2);
    }

    @Test
    void anAdmissionExpiresExactlyAtItsTtlAndItsPlaceGoesToTheNextEntry() throws Exception {
        protect(OPENS);
        AuthenticatedUser alice = db.principal("alice");
        admissionService.join(alice, showtime);
        db.createCustomers(9).forEach(c -> admissionService.join(c, showtime));
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        AuthenticatedUser late = db.principal("bob");
        admissionService.join(late, showtime);
        UUID admission = queue.admissionId(showtime, alice.id());
        Instant expiry = CLOSES.plus(ADMISSION_TTL);

        clock.set(expiry.minusNanos(1000));
        allocator.allocate(queue.queueId(showtime));
        mockMvc.perform(get("/api/admissions/{id}", admission).with(ALICE))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("ADMITTED"))
                .andExpect(jsonPath("$.expiresAt").value(expiry.toString()));
        mockMvc.perform(get("/api/showtimes/{id}/queue/me", showtime).with(ALICE))
                .andExpect(jsonPath("$.admission.admissionId").value(admission.toString()));
        assertThat(queue.entryStatus(showtime, late.id())).as("all 10 slots still taken").isEqualTo("WAITING");

        clock.set(expiry);
        mockMvc.perform(get("/api/admissions/{id}", admission).with(ALICE))
                .andExpect(jsonPath("$.status").value("FORFEITED"));
        mockMvc.perform(get("/api/showtimes/{id}/queue/me", showtime).with(ALICE))
                .andExpect(jsonPath("$.admission").doesNotExist());
        allocator.allocate(queue.queueId(showtime));

        assertThat(queue.entryStatus(showtime, alice.id())).isEqualTo("FORFEITED");
        assertThat(queue.entries(showtime, "FORFEITED")).isEqualTo(10);
        assertThat(queue.entryStatus(showtime, late.id())).isEqualTo("ADMITTED");
        mockMvc.perform(post("/api/showtimes/{id}/queue", showtime).with(ALICE))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("FORFEITED"));
    }

    @Test
    void noAdmissionIsIssuedOnceTheShowtimeHasStartedAndTheQueueIsNoLongerScheduled() {
        protect(OPENS);
        AuthenticatedUser customer = db.createCustomers(1).getFirst();
        admissionService.join(customer, showtime);
        clock.set(CLOSES);
        assertThat(admissionService.queuesNeedingAllocation()).contains(queue.queueId(showtime));
        Instant startsAt = jdbcTemplate.queryForObject("SELECT starts_at FROM showtime WHERE id = ?", Instant.class,
                showtime);
        clock.set(startsAt);

        allocator.allocate(queue.queueId(showtime));

        assertThat(queue.queueStatus(showtime)).isEqualTo("DRAWN");
        assertThat(queue.entryStatus(showtime, customer.id())).isEqualTo("WAITING");
        assertThat(admissionService.queuesNeedingAllocation()).doesNotContain(queue.queueId(showtime));
    }

    @Test
    void customersSeeOnlyTheirOwnAdmissionAndPosition() throws Exception {
        protect(OPENS);
        admissionService.join(db.principal("alice"), showtime);
        admissionService.join(db.principal("bob"), showtime);
        clock.set(CLOSES);
        allocator.allocate(queue.queueId(showtime));
        UUID alices = queue.admissionId(showtime, db.userId("alice"));

        mockMvc.perform(get("/api/admissions/{id}", alices).with(ALICE)).andExpect(status().isOk())
                .andExpect(jsonPath("$.showtimeId").value(showtime));
        mockMvc.perform(get("/api/admissions/{id}", alices).with(BOB)).andExpect(status().isNotFound());
        mockMvc.perform(get("/api/admissions/{id}", UUID.randomUUID()).with(ALICE)).andExpect(status().isNotFound());
        mockMvc.perform(get("/api/admissions/{id}", alices)).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/showtimes/{id}/queue/me", showtime).with(ALICE))
                .andExpect(jsonPath("$.status").value("ADMITTED"))
                .andExpect(jsonPath("$.position").doesNotExist())
                .andExpect(jsonPath("$.drawCompleted").value(true));
    }

    @Test
    void waitingCustomersSeeTheirPositionAfterTheDraw() throws Exception {
        protect(OPENS);
        List<AuthenticatedUser> customers = new ArrayList<>(db.createCustomers(10));
        customers.forEach(c -> admissionService.join(c, showtime));
        admissionService.join(db.principal("alice"), showtime);
        clock.set(CLOSES);
        // With no AVAILABLE seat no admission is issued, so everyone stays waiting in rank order.
        queue.occupyAllButSeats(showtime, customers.getFirst().id(), 0, OPENS);
        allocator.allocate(queue.queueId(showtime));

        int rank = queue.rank(showtime, db.userId("alice"));
        mockMvc.perform(get("/api/showtimes/{id}/queue/me", showtime).with(ALICE))
                .andExpect(jsonPath("$.status").value("WAITING"))
                .andExpect(jsonPath("$.rank").value(rank))
                .andExpect(jsonPath("$.position").value(rank));
        assertThat(queue.entries(showtime, "ADMITTED")).as("no seat is AVAILABLE").isZero();
    }

    private void protect(Instant opensAt) {
        protectedSales.protect(showtime, opensAt, WINDOW);
    }
}
