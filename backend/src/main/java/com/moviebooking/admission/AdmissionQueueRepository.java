package com.moviebooking.admission;

import java.time.Instant;
import java.util.List;
import java.util.Optional;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

/** Locking reads are native SQL so the exact lock clause is visible (as in ShowSeatRepository). */
public interface AdmissionQueueRepository extends JpaRepository<AdmissionQueue, Long> {

    Optional<AdmissionQueue> findByShowtimeId(long showtimeId);

    boolean existsByShowtimeId(long showtimeId);

    @Query(value = "SELECT * FROM admission_queue WHERE showtime_id = :showtimeId FOR UPDATE", nativeQuery = true)
    Optional<AdmissionQueue> lockByShowtimeId(@Param("showtimeId") long showtimeId);

    /** Only the id: loading the entity here would leave an unlocked, possibly stale copy in the session. */
    @Query(value = "SELECT showtime_id FROM admission_queue WHERE id = :id", nativeQuery = true)
    Optional<Long> findShowtimeId(@Param("id") long id);

    @Query(value = "SELECT * FROM admission_queue WHERE id = :id FOR UPDATE", nativeQuery = true)
    Optional<AdmissionQueue> lockById(@Param("id") long id);

    /**
     * Queues the allocator still has work for: a draw due, outstanding or waiting entries, or
     * inventory that must be reallocated. A started showtime is skipped once nothing is admitted,
     * offered, released or held past its expiry. This reads {@code show_seat} and {@code seat_hold}
     * only to discover that work; the allocator transaction is what changes them.
     */
    @Query(value = """
            SELECT q.id FROM admission_queue q
            JOIN showtime st ON st.id = q.showtime_id
            WHERE (q.status = 'OPEN' AND q.window_closes_at <= :now)
               OR (q.status = 'DRAWN' AND (
                       EXISTS (SELECT 1 FROM queue_entry e WHERE e.queue_id = q.id AND e.status = 'ADMITTED')
                    OR EXISTS (SELECT 1 FROM queue_entry e WHERE e.queue_id = q.id AND e.status = 'OFFERED')
                    OR EXISTS (SELECT 1 FROM queue_entry e
                               WHERE e.queue_id = q.id AND e.status = 'WAITING'
                                 AND st.status = 'SCHEDULED' AND st.starts_at > :now)
                    OR EXISTS (SELECT 1 FROM show_seat s
                               WHERE s.showtime_id = q.showtime_id AND s.status IN ('RELEASED', 'OFFERED'))
                    OR EXISTS (SELECT 1 FROM seat_hold h
                               WHERE h.showtime_id = q.showtime_id AND h.status = 'ACTIVE' AND h.expires_at <= :now)))
            ORDER BY q.id""", nativeQuery = true)
    List<Long> findIdsNeedingAllocation(@Param("now") Instant now);

    /** Transaction-local, like SET LOCAL; a longer lock wait fails with SQLSTATE 55P03. */
    @Query(value = "SELECT set_config('lock_timeout', :timeout, true)", nativeQuery = true)
    String setLocalLockTimeout(@Param("timeout") String timeout);
}
