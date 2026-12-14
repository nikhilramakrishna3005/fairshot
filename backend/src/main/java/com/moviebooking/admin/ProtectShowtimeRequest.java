package com.moviebooking.admin;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

/** Body of POST /api/admin/showtimes/{id}/admission-queue. */
public record ProtectShowtimeRequest(Instant opensAt, Integer openingWindowSeconds) {

    static final int MAX_OPENING_WINDOW_SECONDS = 3600;

    List<String> invalidFields() {
        List<String> invalid = new ArrayList<>();
        if (opensAt == null) {
            invalid.add("opensAt");
        }
        if (openingWindowSeconds == null || openingWindowSeconds < 1 || openingWindowSeconds > MAX_OPENING_WINDOW_SECONDS) {
            invalid.add("openingWindowSeconds");
        }
        return invalid;
    }
}
