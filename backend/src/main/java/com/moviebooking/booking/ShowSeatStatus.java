package com.moviebooking.booking;

public enum ShowSeatStatus {
    AVAILABLE,
    HELD,
    BOOKED,
    /** Came back from a hold or an offer. Not publicly claimable (D8, D26). */
    RELEASED,
    /** Exclusively offered to one queue entry until offer_expires_at (D8, D15). */
    OFFERED
}
