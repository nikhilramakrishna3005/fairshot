package com.moviebooking.admission;

/** CONSUMED and FORFEITED are final: an entry gets one turn and is never re-queued (D16, D17). */
public enum EntryStatus {
    WAITING,
    ADMITTED,
    CONSUMED,
    FORFEITED
}
