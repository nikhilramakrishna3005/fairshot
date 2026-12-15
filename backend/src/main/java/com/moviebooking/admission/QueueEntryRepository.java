package com.moviebooking.admission;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

/**
 * Every caller that changes entries already holds the queue row lock, which serializes all
 * changes to one queue's entries; multi-row reads below lock in rank order only under that lock
 * (docs/fairness-model.md §7.2 rule 3).
 */
public interface QueueEntryRepository extends JpaRepository<QueueEntry, Long> {

    Optional<QueueEntry> findByQueueIdAndCustomerId(long queueId, long customerId);

    Optional<QueueEntry> findByAdmissionId(UUID admissionId);

    @Query(value = "SELECT * FROM queue_entry WHERE admission_id = :admissionId FOR UPDATE", nativeQuery = true)
    Optional<QueueEntry> lockByAdmissionId(@Param("admissionId") UUID admissionId);

    /** Every entry of the queue, locked in id order. The caller already holds the queue row. */
    @Query(value = """
            SELECT * FROM queue_entry
            WHERE queue_id = :queueId
            ORDER BY id
            FOR UPDATE""", nativeQuery = true)
    List<QueueEntry> lockAll(@Param("queueId") long queueId);

    @Query(value = """
            SELECT * FROM queue_entry
            WHERE queue_id = :queueId AND customer_id = :customerId
            FOR UPDATE""", nativeQuery = true)
    Optional<QueueEntry> lockByCustomer(@Param("queueId") long queueId, @Param("customerId") long customerId);

    @Query(value = """
            SELECT * FROM queue_entry
            WHERE queue_id = :queueId AND band = 'OPENING' AND rank IS NULL
            ORDER BY id""", nativeQuery = true)
    List<QueueEntry> findUnrankedOpening(@Param("queueId") long queueId);

    @Query(value = """
            SELECT * FROM queue_entry
            WHERE queue_id = :queueId AND band = 'LATE' AND rank IS NULL
            ORDER BY joined_at, arrival_seq""", nativeQuery = true)
    List<QueueEntry> findUnrankedLate(@Param("queueId") long queueId);

    @Query(value = "SELECT coalesce(max(rank), 0) FROM queue_entry WHERE queue_id = :queueId", nativeQuery = true)
    int maxRank(@Param("queueId") long queueId);

    long countByQueueIdAndStatus(long queueId, EntryStatus status);

    @Query(value = """
            SELECT count(*) FROM queue_entry
            WHERE queue_id = :queueId AND status = 'WAITING' AND rank < :rank""", nativeQuery = true)
    long countWaitingAhead(@Param("queueId") long queueId, @Param("rank") int rank);

    @Query(value = """
            SELECT * FROM queue_entry
            WHERE queue_id = :queueId AND status = 'WAITING' AND rank IS NOT NULL
            ORDER BY rank
            LIMIT :limit
            FOR UPDATE""", nativeQuery = true)
    List<QueueEntry> lockNextWaiting(@Param("queueId") long queueId, @Param("limit") int limit);

}
