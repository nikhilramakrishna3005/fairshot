package com.moviebooking.admission;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * One customer's place in one showtime's queue (D2). {@code status} can stay ADMITTED after the
 * admission expires until the allocator marks it, so decisions use {@link #hasLiveAdmissionAt}.
 * {@code arrival_seq} is assigned by the database and only used in SQL ordering.
 */
@Entity
@Table(name = "queue_entry")
public class QueueEntry {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "queue_id", nullable = false)
    private Long queueId;

    @Column(name = "showtime_id", nullable = false)
    private long showtimeId;

    @Column(name = "customer_id", nullable = false)
    private long customerId;

    @Column(name = "joined_at", nullable = false)
    private Instant joinedAt;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private EntryBand band;

    private Integer rank;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private EntryStatus status;

    @Column(name = "admission_id")
    private UUID admissionId;

    @Column(name = "admitted_at")
    private Instant admittedAt;

    @Column(name = "admission_expires_at")
    private Instant admissionExpiresAt;

    @Column(name = "consumed_at")
    private Instant consumedAt;

    protected QueueEntry() {
    }

    static QueueEntry join(AdmissionQueue queue, long customerId, Instant now, Integer rank) {
        QueueEntry entry = new QueueEntry();
        entry.queueId = queue.getId();
        entry.showtimeId = queue.getShowtimeId();
        entry.customerId = customerId;
        entry.joinedAt = now;
        entry.band = queue.isLateArrivalAt(now) ? EntryBand.LATE : EntryBand.OPENING;
        entry.rank = rank;
        entry.status = EntryStatus.WAITING;
        return entry;
    }

    public Long getId() {
        return id;
    }

    public long getShowtimeId() {
        return showtimeId;
    }

    public long getCustomerId() {
        return customerId;
    }

    public Instant getJoinedAt() {
        return joinedAt;
    }

    public EntryBand getBand() {
        return band;
    }

    public Integer getRank() {
        return rank;
    }

    public EntryStatus getStatus() {
        return status;
    }

    public UUID getAdmissionId() {
        return admissionId;
    }

    public Instant getAdmissionExpiresAt() {
        return admissionExpiresAt;
    }

    public boolean hasLiveAdmissionAt(Instant now) {
        return status == EntryStatus.ADMITTED && now.isBefore(admissionExpiresAt);
    }

    /** Status as the owner should see it: an overdue admission is FORFEITED even before the allocator runs. */
    public EntryStatus effectiveStatusAt(Instant now) {
        if (status == EntryStatus.ADMITTED && !now.isBefore(admissionExpiresAt)) {
            return EntryStatus.FORFEITED;
        }
        return status;
    }

    void assignRank(int newRank) {
        if (rank != null) {
            throw new IllegalStateException("Entry " + id + " is already ranked");
        }
        rank = newRank;
    }

    void admit(UUID newAdmissionId, Instant now, Duration ttl) {
        require(EntryStatus.WAITING);
        if (rank == null) {
            throw new IllegalStateException("Entry " + id + " cannot be admitted before it is ranked");
        }
        status = EntryStatus.ADMITTED;
        admissionId = newAdmissionId;
        admittedAt = now;
        admissionExpiresAt = now.plus(ttl);
    }

    void consume(Instant now) {
        if (!hasLiveAdmissionAt(now)) {
            throw new IllegalStateException("Entry " + id + " has no live admission at " + now);
        }
        status = EntryStatus.CONSUMED;
        consumedAt = now;
    }

    /** A waiting entry now owns one exclusive offer. An admitted fallback stays ADMITTED. */
    void markOffered() {
        require(EntryStatus.WAITING);
        if (rank == null) {
            throw new IllegalStateException("Entry " + id + " cannot be offered before it is ranked");
        }
        status = EntryStatus.OFFERED;
    }

    /**
     * Accepting an offer ends the entry's turn (D9, D17). An admitted entry may do this after its
     * admission has expired, as long as the offer itself is still live; the caller checks that.
     */
    void consumeOffer(Instant now) {
        if (status != EntryStatus.OFFERED && status != EntryStatus.ADMITTED) {
            throw new IllegalStateException("Entry " + id + " is " + status + " and has no offer to accept");
        }
        status = EntryStatus.CONSUMED;
        consumedAt = now;
    }

    void forfeit() {
        require(EntryStatus.ADMITTED);
        status = EntryStatus.FORFEITED;
    }

    /** An exclusive offer expired. The entry loses its place (D10, D16). */
    void forfeitOffer() {
        require(EntryStatus.OFFERED);
        status = EntryStatus.FORFEITED;
    }

    /** Cancellation of a showtime that this waiting entry never held (D21). */
    void close() {
        require(EntryStatus.WAITING);
        status = EntryStatus.CLOSED;
    }

    private void require(EntryStatus expected) {
        if (status != expected) {
            throw new IllegalStateException("Entry " + id + " is " + status + ", not " + expected);
        }
    }
}
