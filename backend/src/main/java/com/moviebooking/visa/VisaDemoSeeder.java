package com.moviebooking.visa;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.DayOfWeek;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import com.moviebooking.booking.ProtectedSaleService;
import com.moviebooking.theater.NewShowtime;
import com.moviebooking.theater.TheaterService;

/**
 * Idempotent VISA demo catalog and rolling protected slots. Enabled only when
 * {@code fairshot.visa-demo.seed=true} and refused on {@code *_bench} databases so Flyway-applied
 * DDL never carries visa DML into the benchmark stack.
 */
@Component
@ConditionalOnProperty(name = "fairshot.visa-demo.seed", havingValue = "true")
public class VisaDemoSeeder implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(VisaDemoSeeder.class);

    static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");
    static final BigDecimal FEE = new BigDecimal("185.00");
    static final String SCREEN_NAME = "Interview Room 1";
    static final int WEEKDAYS_AHEAD = 5;
    static final List<LocalTime> MORNING_SLOTS = List.of(LocalTime.of(9, 0), LocalTime.of(10, 30), LocalTime.of(12, 0));

    private static final List<CitySeed> CITIES = List.of(
            new CitySeed("Hyderabad", "TS"),
            new CitySeed("Mumbai", "MH"),
            new CitySeed("Chennai", "TN"),
            new CitySeed("New Delhi", "DL"),
            new CitySeed("Kolkata", "WB"));

    private static final List<CategorySeed> CATEGORIES = List.of(
            new CategorySeed("F-1 student visa (simulated)", "F-1", LocalDate.of(2020, 1, 1)),
            new CategorySeed("B1/B2 visitor visa (simulated)", "B1-B2", LocalDate.of(2020, 1, 2)),
            new CategorySeed("H-1B specialty occupation (simulated)", "H-1B", LocalDate.of(2020, 1, 3)));

    private final JdbcTemplate jdbc;
    private final TheaterService theaterService;
    private final ProtectedSaleService protectedSales;
    private final Clock clock;

    public VisaDemoSeeder(JdbcTemplate jdbc, TheaterService theaterService, ProtectedSaleService protectedSales,
            Clock clock) {
        this.jdbc = jdbc;
        this.theaterService = theaterService;
        this.protectedSales = protectedSales;
        this.clock = clock;
    }

    @Override
    public void run(ApplicationArguments args) {
        String database = jdbc.queryForObject("SELECT current_database()", String.class);
        if (database != null && database.endsWith("_bench")) {
            log.warn("Skipping visa demo seed: database '{}' looks like a benchmark database", database);
            return;
        }
        log.info("Seeding visa demo catalog and rolling slots (database={})", database);
        List<Long> movieIds = seedCategories();
        List<Long> screenIds = seedConsulates();
        int created = seedRollingSlots(screenIds, movieIds);
        log.info("Visa demo seed complete ({} new protected slots)", created);
    }

    private List<Long> seedCategories() {
        List<Long> ids = new ArrayList<>();
        for (CategorySeed category : CATEGORIES) {
            jdbc.update("""
                    INSERT INTO movie (title, original_language_code, duration_minutes, certification,
                                       release_date, reservation_domain)
                    VALUES (?, 'en', 30, 'NR', ?, 'VISA')
                    ON CONFLICT (title, release_date) DO NOTHING
                    """, category.title(), category.releaseDate());
            Long id = jdbc.queryForObject("""
                    SELECT id FROM movie WHERE title = ? AND release_date = ? AND reservation_domain = 'VISA'
                    """, Long.class, category.title(), category.releaseDate());
            ids.add(id);
        }
        return ids;
    }

    private List<Long> seedConsulates() {
        List<Long> screenIds = new ArrayList<>();
        for (CitySeed city : CITIES) {
            jdbc.update("""
                    INSERT INTO city (name, state_code, time_zone, reservation_domain)
                    VALUES (?, ?, ?, 'VISA')
                    ON CONFLICT (name, state_code) DO NOTHING
                    """, city.name(), city.stateCode(), INDIA.getId());
            // Ensure domain/time zone if a prior row existed without VISA (should not happen for these names).
            jdbc.update("""
                    UPDATE city SET reservation_domain = 'VISA', time_zone = ?
                    WHERE name = ? AND state_code = ? AND reservation_domain <> 'VISA'
                    """, INDIA.getId(), city.name(), city.stateCode());
            long cityId = jdbc.queryForObject(
                    "SELECT id FROM city WHERE name = ? AND state_code = ?", Long.class, city.name(),
                    city.stateCode());

            String theaterName = "U.S. Consulate General — " + city.name() + " (simulated)";
            String address = "Simulated consular section, " + city.name() + ", India";
            jdbc.update("""
                    INSERT INTO theater (city_id, name, address, reservation_domain)
                    VALUES (?, ?, ?, 'VISA')
                    ON CONFLICT (city_id, name) DO NOTHING
                    """, cityId, theaterName, address);
            jdbc.update("""
                    UPDATE theater SET reservation_domain = 'VISA'
                    WHERE city_id = ? AND name = ? AND reservation_domain <> 'VISA'
                    """, cityId, theaterName);
            long theaterId = jdbc.queryForObject(
                    "SELECT id FROM theater WHERE city_id = ? AND name = ?", Long.class, cityId, theaterName);

            jdbc.update("""
                    INSERT INTO screen (theater_id, name)
                    VALUES (?, ?)
                    ON CONFLICT (theater_id, name) DO NOTHING
                    """, theaterId, SCREEN_NAME);
            long screenId = jdbc.queryForObject(
                    "SELECT id FROM screen WHERE theater_id = ? AND name = ?", Long.class, theaterId, SCREEN_NAME);
            Integer seatCount = jdbc.queryForObject("SELECT count(*) FROM seat WHERE screen_id = ?", Integer.class,
                    screenId);
            if (seatCount != null && seatCount == 0) {
                jdbc.update("""
                        INSERT INTO seat (screen_id, row_label, seat_number, category)
                        VALUES (?, 'A', 1, 'STANDARD'), (?, 'A', 2, 'STANDARD')
                        """, screenId, screenId);
            }
            screenIds.add(screenId);
        }
        return screenIds;
    }

    private int seedRollingSlots(List<Long> screenIds, List<Long> movieIds) {
        Instant now = clock.instant();
        LocalDate today = LocalDate.ofInstant(now, INDIA);
        List<LocalDate> weekdays = nextWeekdays(today, WEEKDAYS_AHEAD);
        int created = 0;
        for (long screenId : screenIds) {
            for (LocalDate day : weekdays) {
                for (int slotIndex = 0; slotIndex < MORNING_SLOTS.size(); slotIndex++) {
                    long movieId = movieIds.get(slotIndex % movieIds.size());
                    LocalDateTime localStart = LocalDateTime.of(day, MORNING_SLOTS.get(slotIndex));
                    // Asia/Kolkata has no DST; wall-clock maps to a single offset.
                    Instant startsAt = localStart.atZone(INDIA).toInstant();
                    if (!startsAt.isAfter(now)) {
                        continue;
                    }
                    Long existing = jdbc.query("""
                            SELECT id FROM showtime
                            WHERE screen_id = ? AND starts_at = ? AND status = 'SCHEDULED'
                            """, rs -> rs.next() ? rs.getLong(1) : null, screenId,
                            startsAt.atOffset(java.time.ZoneOffset.UTC));
                    long showtimeId;
                    if (existing != null) {
                        showtimeId = existing;
                    } else {
                        theaterService.createShowtime(new NewShowtime(movieId, screenId, "en", localStart, FEE, FEE));
                        showtimeId = jdbc.queryForObject("""
                                SELECT id FROM showtime
                                WHERE screen_id = ? AND starts_at = ? AND status = 'SCHEDULED'
                                """, Long.class, screenId, startsAt.atOffset(java.time.ZoneOffset.UTC));
                        created++;
                    }
                    Boolean protectedSale = jdbc.queryForObject(
                            "SELECT EXISTS (SELECT 1 FROM admission_queue WHERE showtime_id = ?)", Boolean.class,
                            showtimeId);
                    if (Boolean.FALSE.equals(protectedSale)) {
                        Instant opensAt = now.minus(Duration.ofMinutes(5));
                        Duration window = Duration.between(opensAt, startsAt).minus(Duration.ofHours(1));
                        if (window.isNegative() || window.isZero()) {
                            window = Duration.ofMinutes(30);
                            if (!opensAt.plus(window).isBefore(startsAt)) {
                                window = Duration.between(opensAt, startsAt).minusSeconds(60);
                            }
                        }
                        if (window.isPositive() && opensAt.plus(window).isBefore(startsAt)) {
                            protectedSales.protect(showtimeId, opensAt, window);
                        } else {
                            log.warn("Skipping protect for showtime {}: opening window cannot close before start",
                                    showtimeId);
                        }
                    }
                }
            }
        }
        return created;
    }

    static List<LocalDate> nextWeekdays(LocalDate fromInclusive, int count) {
        EnumSet<DayOfWeek> weekdays = EnumSet.range(DayOfWeek.MONDAY, DayOfWeek.FRIDAY);
        List<LocalDate> days = new ArrayList<>(count);
        LocalDate day = fromInclusive;
        while (days.size() < count) {
            if (weekdays.contains(day.getDayOfWeek())) {
                days.add(day);
            }
            day = day.plusDays(1);
        }
        return days;
    }

    private record CitySeed(String name, String stateCode) {
    }

    private record CategorySeed(String title, String code, LocalDate releaseDate) {
    }
}
