package com.moviebooking.admission;

import java.time.Duration;
import java.time.Instant;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** The protected queue of one showtime (D1). */
@Entity
@Table(name = "admission_queue")
public class AdmissionQueue {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "showtime_id", nullable = false)
    private long showtimeId;

    @Column(name = "opens_at", nullable = false)
    private Instant opensAt;

    @Column(name = "window_closes_at", nullable = false)
    private Instant windowClosesAt;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private QueueStatus status;

    @Column(name = "drawn_at")
    private Instant drawnAt;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    protected AdmissionQueue() {
    }

    static AdmissionQueue open(long showtimeId, Instant opensAt, Duration openingWindow, Instant now) {
        AdmissionQueue queue = new AdmissionQueue();
        queue.showtimeId = showtimeId;
        queue.opensAt = opensAt;
        queue.windowClosesAt = opensAt.plus(openingWindow);
        queue.status = QueueStatus.OPEN;
        queue.createdAt = now;
        return queue;
    }

    public Long getId() {
        return id;
    }

    public long getShowtimeId() {
        return showtimeId;
    }

    public Instant getOpensAt() {
        return opensAt;
    }

    public Instant getWindowClosesAt() {
        return windowClosesAt;
    }

    public QueueStatus getStatus() {
        return status;
    }

    public boolean isDrawn() {
        return status == QueueStatus.DRAWN;
    }

    boolean acceptsJoinsAt(Instant now) {
        return !now.isBefore(opensAt);
    }

    /** Entries joining from this instant on are ranked by arrival, after every draw entry. */
    boolean isLateArrivalAt(Instant now) {
        return !now.isBefore(windowClosesAt);
    }

    boolean isDrawDueAt(Instant now) {
        return status == QueueStatus.OPEN && !now.isBefore(windowClosesAt);
    }

    void markDrawn(Instant now) {
        if (!isDrawDueAt(now)) {
            throw new IllegalStateException("Queue " + id + " cannot be drawn at " + now);
        }
        status = QueueStatus.DRAWN;
        drawnAt = now;
    }

    public boolean isClosed() {
        return status == QueueStatus.CLOSED;
    }

    void close() {
        if (status != QueueStatus.CLOSED) {
            status = QueueStatus.CLOSED;
        }
    }
}
