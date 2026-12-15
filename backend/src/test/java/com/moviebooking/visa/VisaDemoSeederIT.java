package com.moviebooking.visa;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.everyItem;
import static org.hamcrest.Matchers.hasItem;
import static org.hamcrest.Matchers.is;
import static org.hamcrest.Matchers.not;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.moviebooking.MutableClock;
import com.moviebooking.TestClockConfiguration;
import com.moviebooking.TestcontainersConfiguration;
import com.moviebooking.admission.AdmissionService;
import com.moviebooking.booking.AdmissionAllocator;
import com.moviebooking.booking.BookingService;
import com.moviebooking.booking.CheckoutService;
import com.moviebooking.booking.HoldService;
import com.moviebooking.booking.HoldService.HoldResult;
import com.moviebooking.booking.ProtectedSaleFixtures;
import com.moviebooking.payment.PaymentScenario;
import com.moviebooking.security.AuthenticatedUser;
import com.moviebooking.security.Role;

/**
 * Visa demo seeder and façade against PostgreSQL. Seed runs at context startup because
 * {@code fairshot.visa-demo.seed=true}; other ITs keep the default off so V7 counts stay stable.
 */
@SpringBootTest
@AutoConfigureMockMvc
@Import({ TestcontainersConfiguration.class, TestClockConfiguration.class })
@TestPropertySource(properties = "fairshot.visa-demo.seed=true")
class VisaDemoSeederIT {

    private static final ZoneId KOLKATA = ZoneId.of("Asia/Kolkata");

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private MutableClock clock;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private VisaDemoSeeder seeder;

    @Autowired
    private AdmissionService admissions;

    @Autowired
    private AdmissionAllocator allocator;

    @Autowired
    private HoldService holds;

    @Autowired
    private CheckoutService checkout;

    @Autowired
    private BookingService bookings;

    private ProtectedSaleFixtures queue;
    private AuthenticatedUser alice;

    @BeforeEach
    void resetClock() {
        clock.set(TestClockConfiguration.START);
        queue = new ProtectedSaleFixtures(jdbc);
        long aliceId = jdbc.queryForObject("SELECT id FROM app_user WHERE username = 'alice'", Long.class);
        alice = new AuthenticatedUser(aliceId, "alice", "{noop}unused", "Alice (demo customer)", Role.CUSTOMER,
                Set.of());
    }

    @Test
    void seedIsIdempotentOnRestart() {
        long moviesBefore = count("SELECT count(*) FROM movie WHERE reservation_domain = 'VISA'");
        long citiesBefore = count("SELECT count(*) FROM city WHERE reservation_domain = 'VISA'");
        long theatersBefore = count("SELECT count(*) FROM theater WHERE reservation_domain = 'VISA'");
        long showtimesBefore = count("""
                SELECT count(*) FROM showtime st
                JOIN movie m ON m.id = st.movie_id
                WHERE m.reservation_domain = 'VISA'""");
        long queuesBefore = count("""
                SELECT count(*) FROM admission_queue aq
                JOIN showtime st ON st.id = aq.showtime_id
                JOIN movie m ON m.id = st.movie_id
                WHERE m.reservation_domain = 'VISA'""");

        seeder.run(null);

        assertThat(count("SELECT count(*) FROM movie WHERE reservation_domain = 'VISA'")).isEqualTo(moviesBefore);
        assertThat(count("SELECT count(*) FROM city WHERE reservation_domain = 'VISA'")).isEqualTo(citiesBefore);
        assertThat(count("SELECT count(*) FROM theater WHERE reservation_domain = 'VISA'")).isEqualTo(theatersBefore);
        assertThat(count("""
                SELECT count(*) FROM showtime st
                JOIN movie m ON m.id = st.movie_id
                WHERE m.reservation_domain = 'VISA'""")).isEqualTo(showtimesBefore);
        assertThat(count("""
                SELECT count(*) FROM admission_queue aq
                JOIN showtime st ON st.id = aq.showtime_id
                JOIN movie m ON m.id = st.movie_id
                WHERE m.reservation_domain = 'VISA'""")).isEqualTo(queuesBefore);
        assertThat(moviesBefore).isEqualTo(3);
        assertThat(citiesBefore).isEqualTo(5);
        assertThat(theatersBefore).isEqualTo(5);
    }

    @Test
    void rollingSlotsStayIdempotentAcrossRepeatedStartupsOnDifferentDates() {
        Instant later = TestClockConfiguration.START.plus(java.time.Duration.ofDays(9));
        clock.set(later);
        seeder.run(null);
        long afterFirst = visaShowtimeCount();
        seeder.run(null);
        seeder.run(null);

        assertThat(visaShowtimeCount()).isEqualTo(afterFirst);
        assertThat(count("""
                SELECT count(*) FROM (
                    SELECT st.screen_id, st.starts_at FROM showtime st
                    JOIN movie m ON m.id = st.movie_id
                    WHERE m.reservation_domain = 'VISA'
                    GROUP BY st.screen_id, st.starts_at HAVING count(*) > 1) dup""")).isZero();

        List<LocalDate> expectedDays = VisaDemoSeeder.nextWeekdays(LocalDate.ofInstant(later, KOLKATA),
                VisaDemoSeeder.WEEKDAYS_AHEAD);
        for (LocalDate day : expectedDays) {
            long slotsThatDay = count("""
                    SELECT count(*) FROM showtime st
                    JOIN movie m ON m.id = st.movie_id
                    WHERE m.reservation_domain = 'VISA'
                      AND CAST(st.starts_at AT TIME ZONE 'Asia/Kolkata' AS date) = DATE '%s'
                      AND st.starts_at > TIMESTAMPTZ '%s'""".formatted(day, later));
            long expected = day.equals(LocalDate.ofInstant(later, KOLKATA))
                    ? VisaDemoSeeder.MORNING_SLOTS.stream()
                            .filter(time -> day.atTime(time).atZone(KOLKATA).toInstant().isAfter(later)).count() * 5
                    : VisaDemoSeeder.MORNING_SLOTS.size() * 5L;
            assertThat(slotsThatDay).as("slots on %s", day).isEqualTo(expected);
        }
        assertThat(count("""
                SELECT count(*) FROM showtime st
                JOIN movie m ON m.id = st.movie_id
                WHERE m.reservation_domain = 'VISA' AND st.starts_at > TIMESTAMPTZ '%s'
                  AND NOT EXISTS (SELECT 1 FROM admission_queue aq WHERE aq.showtime_id = st.id)""".formatted(later)))
                .as("every future visa slot is protected").isZero();
    }

    @Test
    void visaCatalogIsSeparatedFromMovieDiscovery() throws Exception {
        mockMvc.perform(get("/api/movies"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[*].title", not(hasItem("F-1 student visa (simulated)"))))
                .andExpect(jsonPath("$.length()").value(8));

        mockMvc.perform(get("/api/cities"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[*].name", not(hasItem("Hyderabad"))))
                .andExpect(jsonPath("$[*].name", hasItem("Dallas")))
                .andExpect(jsonPath("$.length()").value(3));

        mockMvc.perform(get("/api/showtimes").param("q", "F-1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.totalItems").value(0));

        mockMvc.perform(get("/api/visa/categories"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(3))
                .andExpect(jsonPath("$[*].code", hasItem("F-1")))
                .andExpect(jsonPath("$[*].reservationDomain", everyItem(is("VISA"))))
                .andExpect(jsonPath("$[0].disclaimer").isNotEmpty());

        mockMvc.perform(get("/api/visa/consulates"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(5))
                .andExpect(jsonPath("$[*].timeZone", everyItem(is("Asia/Kolkata"))))
                .andExpect(jsonPath("$[*].reservationDomain", everyItem(is("VISA"))));
    }

    @Test
    void slotsUseIndiaTimezoneAndProtectedCapacity() throws Exception {
        long consulateId = jdbc.queryForObject("""
                SELECT t.id FROM theater t
                WHERE t.reservation_domain = 'VISA' AND t.name LIKE '%Hyderabad%'
                """, Long.class);
        long categoryId = jdbc.queryForObject("""
                SELECT id FROM movie WHERE reservation_domain = 'VISA' AND title LIKE 'F-1%'
                """, Long.class);
        // Morning slots on "today" may already be past relative to the clock; use a seeded future day.
        LocalDate day = jdbc.queryForObject("""
                SELECT CAST((st.starts_at AT TIME ZONE c.time_zone) AS date)
                FROM showtime st
                JOIN movie m ON m.id = st.movie_id
                JOIN screen sc ON sc.id = st.screen_id
                JOIN theater t ON t.id = sc.theater_id
                JOIN city c ON c.id = t.city_id
                WHERE t.id = ? AND m.id = ? AND st.starts_at > ?
                ORDER BY st.starts_at LIMIT 1
                """, LocalDate.class, consulateId, categoryId,
                clock.instant().atOffset(java.time.ZoneOffset.UTC));

        MvcResult slotsResult = mockMvc.perform(get("/api/visa/slots")
                        .param("consulateId", String.valueOf(consulateId))
                        .param("categoryId", String.valueOf(categoryId))
                        .param("date", day.toString()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].timeZone").value("Asia/Kolkata"))
                .andExpect(jsonPath("$[0].capacity").value(2))
                .andExpect(jsonPath("$[0].protected").value(true))
                .andExpect(jsonPath("$[0].fee.amount").value(185.00))
                .andExpect(jsonPath("$[0].reservationDomain").value("VISA"))
                .andReturn();

        JsonNode slots = objectMapper.readTree(slotsResult.getResponse().getContentAsString());
        assertThat(slots.isArray()).isTrue();
        assertThat(slots.size()).isGreaterThanOrEqualTo(1);
        long slotId = slots.get(0).get("slotId").asLong();

        mockMvc.perform(get("/api/visa/slots/{id}", slotId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.slotId").value((int) slotId))
                .andExpect(jsonPath("$.localStartsAt").value(org.hamcrest.Matchers.containsString("+05:30")));

        mockMvc.perform(get("/api/visa/slots/{id}/inventory", slotId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.units.length()").value(2))
                .andExpect(jsonPath("$.units[*].label", hasItem("A1")))
                .andExpect(jsonPath("$.units[*].label", hasItem("A2")))
                .andExpect(jsonPath("$.reservationDomain").value("VISA"));

        mockMvc.perform(get("/api/showtimes/{id}", slotId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.reservationDomain").value("VISA"));

        mockMvc.perform(get("/api/showtimes/{id}/seats", slotId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.reservationDomain").value("VISA"))
                .andExpect(jsonPath("$.seats.length()").value(2));
    }

    @Test
    void invalidOrMovieIdsAreNotFoundOnVisaApi() throws Exception {
        mockMvc.perform(get("/api/visa/slots")
                        .param("consulateId", "999999")
                        .param("categoryId", "1")
                        .param("date", "2026-11-03"))
                .andExpect(status().isNotFound());

        long movieShowtime = jdbc.queryForObject("""
                SELECT st.id FROM showtime st
                JOIN movie m ON m.id = st.movie_id
                WHERE m.reservation_domain = 'MOVIE'
                ORDER BY st.starts_at, st.id LIMIT 1
                """, Long.class);

        mockMvc.perform(get("/api/visa/slots/{id}", movieShowtime))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/visa/slots/{id}/inventory", movieShowtime))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/visa/slots/{id}", 999999999L))
                .andExpect(status().isNotFound());
    }

    @Test
    void holdAndBookingResponsesCarryVisaReservationDomain() {
        // Prefer a Mumbai slot so Hyderabad inventory assertions stay independent when tests share the DB.
        long slotId = jdbc.queryForObject("""
                SELECT st.id FROM showtime st
                JOIN movie m ON m.id = st.movie_id
                JOIN screen sc ON sc.id = st.screen_id
                JOIN theater t ON t.id = sc.theater_id
                JOIN admission_queue aq ON aq.showtime_id = st.id
                WHERE m.reservation_domain = 'VISA' AND t.name LIKE '%Mumbai%'
                  AND st.status = 'SCHEDULED' AND st.starts_at > ?
                  AND NOT EXISTS (SELECT 1 FROM show_seat ss WHERE ss.showtime_id = st.id AND ss.status <> 'AVAILABLE')
                ORDER BY st.starts_at, st.id LIMIT 1
                """, Long.class, clock.instant().atOffset(java.time.ZoneOffset.UTC));
        long seatId = jdbc.queryForObject(
                "SELECT min(seat_id) FROM show_seat WHERE showtime_id = ?", Long.class, slotId);

        Instant opensAt = jdbc.queryForObject(
                "SELECT opens_at FROM admission_queue WHERE showtime_id = ?", Instant.class, slotId);
        Instant closesAt = jdbc.queryForObject(
                "SELECT window_closes_at FROM admission_queue WHERE showtime_id = ?", Instant.class, slotId);
        clock.set(opensAt.plusSeconds(1));
        admissions.join(alice, slotId);
        clock.set(closesAt.plusSeconds(1));
        allocator.allocate(queue.queueId(slotId));
        assertThat(queue.entryStatus(slotId, alice.id())).isEqualTo("ADMITTED");
        UUID admissionId = queue.admissionId(slotId, alice.id());

        HoldResult hold = holds.createHold(alice, slotId, List.of(seatId), admissionId);
        assertThat(hold.reservationDomain()).isEqualTo("VISA");
        assertThat(holds.getHold(alice, hold.holdId()).reservationDomain()).isEqualTo("VISA");

        var outcome = checkout.pay(alice, hold.holdId(), "visa-domain-" + hold.holdId(), PaymentScenario.SUCCESS);
        assertThat(outcome.booking().reservationDomain()).isEqualTo("VISA");
        assertThat(outcome.booking().totalAmount()).isEqualByComparingTo("185.00");
        assertThat(bookings.getForCustomer(alice, outcome.booking().bookingId()).reservationDomain())
                .isEqualTo("VISA");
        assertThat(bookings.listForCustomer(alice, new com.moviebooking.booking.BookingPageRequest(0, 20))
                .items().stream().anyMatch(item -> "VISA".equals(item.reservationDomain()))).isTrue();
    }

    @Test
    void seatsAreStandardOnlyWithFlatFee() {
        List<BigDecimal> prices = jdbc.queryForList("""
                SELECT DISTINCT ss.price FROM show_seat ss
                JOIN showtime st ON st.id = ss.showtime_id
                JOIN movie m ON m.id = st.movie_id
                WHERE m.reservation_domain = 'VISA'
                """, BigDecimal.class);
        assertThat(prices).containsExactly(new BigDecimal("185.00"));

        assertThat(count("""
                SELECT count(*) FROM seat se
                JOIN screen sc ON sc.id = se.screen_id
                JOIN theater t ON t.id = sc.theater_id
                WHERE t.reservation_domain = 'VISA' AND se.category <> 'STANDARD'
                """)).isZero();
    }

    private long visaShowtimeCount() {
        return count("""
                SELECT count(*) FROM showtime st
                JOIN movie m ON m.id = st.movie_id
                WHERE m.reservation_domain = 'VISA'""");
    }

    private long count(String sql) {
        return jdbc.queryForObject(sql, Long.class);
    }
}
