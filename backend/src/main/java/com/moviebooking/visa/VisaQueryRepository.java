package com.moviebooking.visa;

import java.math.BigDecimal;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Types;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Optional;

import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import com.moviebooking.visa.VisaDtos.CategoryRef;
import com.moviebooking.visa.VisaDtos.CategoryView;
import com.moviebooking.visa.VisaDtos.ConsulateRef;
import com.moviebooking.visa.VisaDtos.ConsulateView;
import com.moviebooking.visa.VisaDtos.FeeView;
import com.moviebooking.visa.VisaDtos.SlotView;

/** Read-only VISA-domain catalog and slot queries. */
@Repository
public class VisaQueryRepository {

    private static final DateTimeFormatter LOCAL = DateTimeFormatter.ISO_OFFSET_DATE_TIME;

    private final NamedParameterJdbcTemplate jdbc;

    public VisaQueryRepository(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public List<CategoryView> findCategories() {
        String sql = """
                SELECT id, title FROM movie
                WHERE reservation_domain = 'VISA'
                ORDER BY title, id""";
        return jdbc.query(sql, (rs, row) -> {
            String title = rs.getString("title");
            return new CategoryView(rs.getLong("id"), categoryCode(title), title, VisaCopy.DISCLAIMER,
                    VisaCopy.RESERVATION_DOMAIN);
        });
    }

    public List<ConsulateView> findConsulates() {
        String sql = """
                SELECT t.id, t.name, t.address, c.name AS city_name, c.state_code, c.time_zone
                FROM theater t
                JOIN city c ON c.id = t.city_id
                WHERE t.reservation_domain = 'VISA' AND c.reservation_domain = 'VISA'
                ORDER BY c.name, t.name, t.id""";
        return jdbc.query(sql, (rs, row) -> new ConsulateView(rs.getLong("id"), rs.getString("name"),
                rs.getString("city_name"), rs.getString("state_code"), rs.getString("time_zone"),
                rs.getString("address"), VisaCopy.DISCLAIMER, VisaCopy.RESERVATION_DOMAIN));
    }

    public List<SlotView> findSlots(long consulateId, long categoryId, LocalDate date, Instant now) {
        MapSqlParameterSource params = new MapSqlParameterSource()
                .addValue("consulateId", consulateId)
                .addValue("categoryId", categoryId)
                .addValue("date", date, Types.DATE)
                .addValue("now", OffsetDateTime.ofInstant(now, ZoneOffset.UTC), Types.TIMESTAMP_WITH_TIMEZONE);
        String sql = """
                SELECT st.id, st.starts_at, st.ends_at,
                       t.id AS theater_id, t.name AS theater_name,
                       c.time_zone,
                       m.id AS movie_id, m.title,
                       (SELECT count(*) FROM show_seat ss WHERE ss.showtime_id = st.id) AS capacity,
                       (SELECT min(ss.price) FROM show_seat ss
                          JOIN seat se ON se.id = ss.seat_id
                         WHERE ss.showtime_id = st.id AND se.category = 'STANDARD') AS fee,
                       EXISTS (SELECT 1 FROM admission_queue aq WHERE aq.showtime_id = st.id) AS protected
                FROM showtime st
                JOIN movie m ON m.id = st.movie_id
                JOIN screen sc ON sc.id = st.screen_id
                JOIN theater t ON t.id = sc.theater_id
                JOIN city c ON c.id = t.city_id
                WHERE t.id = :consulateId
                  AND m.id = :categoryId
                  AND m.reservation_domain = 'VISA'
                  AND t.reservation_domain = 'VISA'
                  AND st.status = 'SCHEDULED'
                  AND st.starts_at > :now
                  AND st.starts_at >= (CAST(CAST(:date AS date) AS timestamp) AT TIME ZONE c.time_zone)
                  AND st.starts_at < (CAST(CAST(:date AS date) + 1 AS timestamp) AT TIME ZONE c.time_zone)
                ORDER BY st.starts_at, st.id""";
        return jdbc.query(sql, params, VisaQueryRepository::slot);
    }

    public Optional<SlotView> findSlot(long slotId, Instant now) {
        MapSqlParameterSource params = new MapSqlParameterSource()
                .addValue("slotId", slotId)
                .addValue("now", OffsetDateTime.ofInstant(now, ZoneOffset.UTC), Types.TIMESTAMP_WITH_TIMEZONE);
        // Domain filter (not starts_at > now): detail of a known VISA slot, including started ones for 404-vs-domain.
        String sql = """
                SELECT st.id, st.starts_at, st.ends_at,
                       t.id AS theater_id, t.name AS theater_name,
                       c.time_zone,
                       m.id AS movie_id, m.title,
                       (SELECT count(*) FROM show_seat ss WHERE ss.showtime_id = st.id) AS capacity,
                       (SELECT min(ss.price) FROM show_seat ss
                          JOIN seat se ON se.id = ss.seat_id
                         WHERE ss.showtime_id = st.id AND se.category = 'STANDARD') AS fee,
                       EXISTS (SELECT 1 FROM admission_queue aq WHERE aq.showtime_id = st.id) AS protected
                FROM showtime st
                JOIN movie m ON m.id = st.movie_id
                JOIN screen sc ON sc.id = st.screen_id
                JOIN theater t ON t.id = sc.theater_id
                JOIN city c ON c.id = t.city_id
                WHERE st.id = :slotId
                  AND m.reservation_domain = 'VISA'
                  AND t.reservation_domain = 'VISA'""";
        return jdbc.query(sql, params, VisaQueryRepository::slot).stream().findFirst();
    }

    public boolean isVisaSlot(long slotId) {
        Long count = jdbc.queryForObject("""
                SELECT count(*) FROM showtime st
                JOIN movie m ON m.id = st.movie_id
                JOIN screen sc ON sc.id = st.screen_id
                JOIN theater t ON t.id = sc.theater_id
                WHERE st.id = :slotId
                  AND m.reservation_domain = 'VISA'
                  AND t.reservation_domain = 'VISA'""",
                new MapSqlParameterSource("slotId", slotId), Long.class);
        return count != null && count > 0;
    }

    public boolean consulateExists(long consulateId) {
        Long count = jdbc.queryForObject(
                "SELECT count(*) FROM theater WHERE id = :id AND reservation_domain = 'VISA'",
                new MapSqlParameterSource("id", consulateId), Long.class);
        return count != null && count > 0;
    }

    public boolean categoryExists(long categoryId) {
        Long count = jdbc.queryForObject(
                "SELECT count(*) FROM movie WHERE id = :id AND reservation_domain = 'VISA'",
                new MapSqlParameterSource("id", categoryId), Long.class);
        return count != null && count > 0;
    }

    private static SlotView slot(ResultSet rs, int row) throws SQLException {
        Instant startsAt = rs.getObject("starts_at", OffsetDateTime.class).toInstant();
        Instant endsAt = rs.getObject("ends_at", OffsetDateTime.class).toInstant();
        ZoneId zone = ZoneId.of(rs.getString("time_zone"));
        ZonedDateTime localStart = startsAt.atZone(zone);
        ZonedDateTime localEnd = endsAt.atZone(zone);
        String title = rs.getString("title");
        BigDecimal fee = rs.getBigDecimal("fee");
        return new SlotView(rs.getLong("id"),
                new ConsulateRef(rs.getLong("theater_id"), rs.getString("theater_name"), zone.getId()),
                new CategoryRef(rs.getLong("movie_id"), categoryCode(title), title), startsAt, endsAt,
                LOCAL.format(localStart), LOCAL.format(localEnd), zone.getId(), rs.getInt("capacity"),
                new FeeView(fee, "USD"), rs.getBoolean("protected"), VisaCopy.DISCLAIMER,
                VisaCopy.RESERVATION_DOMAIN);
    }

    /** Stable short code derived from the seeded title prefix. */
    static String categoryCode(String title) {
        if (title.startsWith("F-1")) {
            return "F-1";
        }
        if (title.startsWith("B1/B2") || title.startsWith("B1-B2")) {
            return "B1-B2";
        }
        if (title.startsWith("H-1B")) {
            return "H-1B";
        }
        return title;
    }
}
