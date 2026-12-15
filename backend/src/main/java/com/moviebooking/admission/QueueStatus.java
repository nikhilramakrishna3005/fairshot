package com.moviebooking.admission;

/** OPEN until the randomized draw has ranked the opening-window entries, then DRAWN. */
public enum QueueStatus {
    OPEN,
    DRAWN,
    /** The showtime was cancelled and the queue no longer accepts joins (D21). */
    CLOSED
}
