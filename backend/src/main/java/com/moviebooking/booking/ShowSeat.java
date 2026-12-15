package com.moviebooking.booking;

import java.io.Serializable;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.UUID;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.IdClass;
import jakarta.persistence.Table;

/**
 * One sellable seat of one showtime: the authoritative record of who owns it. The setters keep
 * the row shape required by {@code show_seat_status_shape_ck}.
 */
@Entity
@Table(name = "show_seat")
@IdClass(ShowSeat.Key.class)
public class ShowSeat {

    @Id
    @Column(name = "showtime_id")
    private long showtimeId;

    @Id
    @Column(name = "seat_id")
    private long seatId;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private ShowSeatStatus status;

    @Column(name = "hold_id")
    private UUID holdId;

    @Column(name = "hold_expires_at")
    private Instant holdExpiresAt;

    @Column(name = "booking_id")
    private UUID bookingId;

    @Column(name = "offer_entry_id")
    private Long offerEntryId;

    @Column(name = "offer_expires_at")
    private Instant offerExpiresAt;

    @Column(nullable = false)
    private BigDecimal price;

    protected ShowSeat() {
    }

    public long getSeatId() {
        return seatId;
    }

    public BigDecimal getPrice() {
        return price;
    }

    public UUID getBookingId() {
        return bookingId;
    }

    public UUID getHoldId() {
        return holdId;
    }

    public Long getOfferEntryId() {
        return offerEntryId;
    }

    public Instant getOfferExpiresAt() {
        return offerExpiresAt;
    }

    /**
     * Status as customers see it at {@code now}: a hold whose expiry has passed counts as
     * available even though the row still says HELD (lazy expiry, no cleanup job).
     */
    public ShowSeatStatus effectiveStatusAt(Instant now) {
        if (status == ShowSeatStatus.HELD && !holdExpiresAt.isAfter(now)) {
            return ShowSeatStatus.AVAILABLE;
        }
        return status;
    }

    /** The status as stored, without lazy expiry. Protected sales decide on this (fairness model §6.2). */
    public ShowSeatStatus storedStatus() {
        return status;
    }

    public boolean isHeldBy(UUID hold) {
        return status == ShowSeatStatus.HELD && holdId.equals(hold);
    }

    /** Live while {@code now} is strictly before {@code offerExpiresAt}. */
    boolean isOfferLiveAt(Instant now) {
        return status == ShowSeatStatus.OFFERED && offerExpiresAt.isAfter(now);
    }

    /** Overwrites any expired hold reference; callers must check availability first. */
    void hold(UUID newHoldId, Instant expiresAt) {
        status = ShowSeatStatus.HELD;
        holdId = newHoldId;
        holdExpiresAt = expiresAt;
        offerEntryId = null;
        offerExpiresAt = null;
    }

    /** Permanent: no code path moves a BOOKED seat to any other status. */
    void book(UUID newBookingId) {
        status = ShowSeatStatus.BOOKED;
        bookingId = newBookingId;
        holdId = null;
        holdExpiresAt = null;
        offerEntryId = null;
        offerExpiresAt = null;
    }

    /** First-come-first-served release, and the allocator's return when nobody is eligible. */
    void release() {
        status = ShowSeatStatus.AVAILABLE;
        holdId = null;
        holdExpiresAt = null;
        offerEntryId = null;
        offerExpiresAt = null;
    }

    /** Protected release: the seat waits for an offer and is not directly holdable (D7, D26). */
    void releaseToPool() {
        status = ShowSeatStatus.RELEASED;
        holdId = null;
        holdExpiresAt = null;
        offerEntryId = null;
        offerExpiresAt = null;
    }

    void offerTo(long entryId, Instant expiresAt) {
        if (status != ShowSeatStatus.RELEASED) {
            throw new IllegalStateException("Seat " + seatId + " is " + status + ", not RELEASED");
        }
        status = ShowSeatStatus.OFFERED;
        offerEntryId = entryId;
        offerExpiresAt = expiresAt;
    }

    /** An expired or superseded offer waits for the next eligible entry. */
    void endOffer() {
        if (status != ShowSeatStatus.OFFERED) {
            throw new IllegalStateException("Seat " + seatId + " is " + status + ", not OFFERED");
        }
        releaseToPool();
    }

    public static class Key implements Serializable {

        private long showtimeId;
        private long seatId;

        protected Key() {
        }

        @Override
        public boolean equals(Object other) {
            return other instanceof Key key && key.showtimeId == showtimeId && key.seatId == seatId;
        }

        @Override
        public int hashCode() {
            return Long.hashCode(showtimeId) * 31 + Long.hashCode(seatId);
        }
    }
}
