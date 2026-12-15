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

    @Query(value = "SELECT * FROM admission_queue WHERE id = :id FOR UPDATE", nativeQuery = true)
    Optional<AdmissionQueue> lockById(@Param("id") long id);

    /**
     * Queues with a draw due, or with entries still waiting for or holding an admission. Queues of
     * showtimes that have started are skipped once no admission is outstanding, so the scheduler
     * does not revisit them forever. Read-only use of theater's showtime table.
     */
    @Query(value = """
            SELECT q.id FROM admission_queue q
            JOIN showtime st ON st.id = q.showtime_id
            WHERE (q.status = 'OPEN' AND q.window_closes_at <= :now)
               OR (q.status = 'DRAWN' AND EXISTS (
                       SELECT 1 FROM queue_entry e
                       WHERE e.queue_id = q.id
                         AND (e.status = 'ADMITTED'
                              OR (e.status = 'WAITING' AND st.status = 'SCHEDULED' AND st.starts_at > :now))))
            ORDER BY q.id""", nativeQuery = true)
    List<Long> findIdsNeedingAllocation(@Param("now") Instant now);

    /** Transaction-local, like SET LOCAL; a longer lock wait fails with SQLSTATE 55P03. */
    @Query(value = "SELECT set_config('lock_timeout', :timeout, true)", nativeQuery = true)
    String setLocalLockTimeout(@Param("timeout") String timeout);
}
