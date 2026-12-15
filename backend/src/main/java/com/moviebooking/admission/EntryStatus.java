package com.moviebooking.admission;

/** CONSUMED and FORFEITED are final: an entry gets one turn and is never re-queued (D16, D17). */
public enum EntryStatus {
    WAITING,
    ADMITTED,
    /** A waiting entry that currently owns one exclusive offer. An admitted fallback stays ADMITTED. */
    OFFERED,
    CONSUMED,
    FORFEITED,
    /** The showtime was cancelled while this entry was still waiting (D21). */
    CLOSED
}
