package com.moviebooking.booking;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

import org.springframework.jdbc.core.JdbcTemplate;

/** Reads protected-sale state with plain SQL, so tests assert what PostgreSQL stored. */
public final class ProtectedSaleFixtures {

    private final JdbcTemplate jdbc;

    public ProtectedSaleFixtures(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public long queueId(long showtimeId) {
        return jdbc.queryForObject("SELECT id FROM admission_queue WHERE showtime_id = ?", Long.class, showtimeId);
    }

    public String queueStatus(long showtimeId) {
        return jdbc.queryForObject("SELECT status FROM admission_queue WHERE showtime_id = ?", String.class, showtimeId);
    }

    public String entryStatus(long showtimeId, long customerId) {
        return jdbc.queryForObject("SELECT status FROM queue_entry WHERE showtime_id = ? AND customer_id = ?",
                String.class, showtimeId, customerId);
    }

    public Integer rank(long showtimeId, long customerId) {
        return jdbc.queryForObject("SELECT rank FROM queue_entry WHERE showtime_id = ? AND customer_id = ?",
                Integer.class, showtimeId, customerId);
    }

    public String band(long showtimeId, long customerId) {
        return jdbc.queryForObject("SELECT band FROM queue_entry WHERE showtime_id = ? AND customer_id = ?",
                String.class, showtimeId, customerId);
    }

    public long entryId(long showtimeId, long customerId) {
        return jdbc.queryForObject("SELECT id FROM queue_entry WHERE showtime_id = ? AND customer_id = ?",
                Long.class, showtimeId, customerId);
    }

    public UUID admissionId(long showtimeId, long customerId) {
        return jdbc.queryForObject("SELECT admission_id FROM queue_entry WHERE showtime_id = ? AND customer_id = ?",
                UUID.class, showtimeId, customerId);
    }

    /** Entry ids in rank order. */
    public List<Long> entriesByRank(long showtimeId) {
        return jdbc.queryForList("SELECT id FROM queue_entry WHERE showtime_id = ? ORDER BY rank", Long.class,
                showtimeId);
    }

    public List<Integer> ranks(long showtimeId) {
        return jdbc.queryForList("SELECT rank FROM queue_entry WHERE showtime_id = ? ORDER BY rank", Integer.class,
                showtimeId);
    }

    public long entries(long showtimeId, String status) {
        return jdbc.queryForObject("SELECT count(*) FROM queue_entry WHERE showtime_id = ? AND status = ?", Long.class,
                showtimeId, status);
    }

    public long distinctAdmissionIds(long showtimeId) {
        return jdbc.queryForObject("SELECT count(DISTINCT admission_id) FROM queue_entry WHERE showtime_id = ?",
                Long.class, showtimeId);
    }

    public Long queueEntryOfHold(UUID holdId) {
        return jdbc.queryForObject("SELECT queue_entry_id FROM seat_hold WHERE id = ?", Long.class, holdId);
    }

    public long availableSeats(long showtimeId) {
        return jdbc.queryForObject("SELECT count(*) FROM show_seat WHERE showtime_id = ? AND status = 'AVAILABLE'",
                Long.class, showtimeId);
    }

    /**
     * Leaves only {@code keepAvailable} seats AVAILABLE by holding the rest under one fixture hold of
     * {@code holderId}, written directly so the setup does not need admissions.
     */
    public void occupyAllButSeats(long showtimeId, long holderId, int keepAvailable, Instant now) {
        UUID holdId = UUID.randomUUID();
        OffsetDateTime created = OffsetDateTime.ofInstant(now, ZoneOffset.UTC);
        OffsetDateTime expires = created.plusHours(1);
        jdbc.update("""
                INSERT INTO seat_hold (id, customer_id, showtime_id, status, expires_at, created_at)
                VALUES (?, ?, ?, 'ACTIVE', ?, ?)""", holdId, holderId, showtimeId, expires, created);
        jdbc.update("""
                UPDATE show_seat SET status = 'HELD', hold_id = ?, hold_expires_at = ?
                WHERE showtime_id = ? AND seat_id IN (
                    SELECT seat_id FROM show_seat WHERE showtime_id = ? ORDER BY seat_id OFFSET ?)""",
                holdId, expires, showtimeId, showtimeId, keepAvailable);
    }
}
