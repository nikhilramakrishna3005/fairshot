package com.moviebooking.booking;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface SeatHoldRepository extends JpaRepository<SeatHold, UUID> {

    boolean existsByShowtimeId(long showtimeId);

    /** The partial unique index guarantees at most one ACTIVE hold per customer and showtime. */
    @Query(value = """
            SELECT * FROM seat_hold
            WHERE customer_id = :customerId AND showtime_id = :showtimeId AND status = 'ACTIVE'
            FOR UPDATE""", nativeQuery = true)
    Optional<SeatHold> lockActiveHold(@Param("customerId") long customerId, @Param("showtimeId") long showtimeId);

    @Query(value = "SELECT * FROM seat_hold WHERE id = :id FOR UPDATE", nativeQuery = true)
    Optional<SeatHold> lockById(@Param("id") UUID id);

    /** Expired ACTIVE holds, locked in id order before their seats (fairness model §7.2). */
    @Query(value = """
            SELECT * FROM seat_hold
            WHERE showtime_id = :showtimeId AND status = 'ACTIVE' AND expires_at <= :now
            ORDER BY id
            FOR UPDATE""", nativeQuery = true)
    List<SeatHold> lockExpiredActive(@Param("showtimeId") long showtimeId, @Param("now") Instant now);

    /** Every hold of the showtime, including converted and released, locked in a stable id order. */
    @Query(value = """
            SELECT * FROM seat_hold
            WHERE showtime_id = :showtimeId
            ORDER BY id
            FOR UPDATE""", nativeQuery = true)
    List<SeatHold> lockAllForShowtime(@Param("showtimeId") long showtimeId);
}
