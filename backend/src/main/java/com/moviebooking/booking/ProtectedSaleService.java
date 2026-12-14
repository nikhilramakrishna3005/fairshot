package com.moviebooking.booking;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.moviebooking.admission.AdmissionService;
import com.moviebooking.admission.AdmissionService.QueueView;
import com.moviebooking.config.ApiException;
import com.moviebooking.theater.Showtime;
import com.moviebooking.theater.TheaterService;

/**
 * Turns a showtime into a protected sale. Takes the showtime lock first, as hold creation does, so
 * no first-come-first-served hold can be created between the check and the queue insert.
 */
@Service
public class ProtectedSaleService {

    private final TheaterService theaterService;
    private final SeatHoldRepository holds;
    private final ShowSeatRepository showSeats;
    private final AdmissionService admissions;
    private final Clock clock;
    private final String lockTimeout;

    public ProtectedSaleService(TheaterService theaterService, SeatHoldRepository holds, ShowSeatRepository showSeats,
            AdmissionService admissions, Clock clock, @Value("${booking.lock-timeout}") Duration lockTimeout) {
        this.theaterService = theaterService;
        this.holds = holds;
        this.showSeats = showSeats;
        this.admissions = admissions;
        this.clock = clock;
        this.lockTimeout = lockTimeout.toMillis() + "ms";
    }

    /** Only a showtime nobody has held yet can be protected, so every seat starts AVAILABLE. */
    @Transactional
    public QueueView protect(long showtimeId, Instant opensAt, Duration openingWindow) {
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        showSeats.setLocalLockTimeout(lockTimeout);
        Showtime showtime = theaterService.lockShowtime(showtimeId);
        if (!showtime.isOpenForHoldsAt(now)) {
            throw ApiException.conflict("SHOWTIME_CLOSED", "The showtime has started or was cancelled",
                    Map.of("showtimeId", showtimeId));
        }
        if (!opensAt.plus(openingWindow).isBefore(showtime.getStartsAt())) {
            throw ApiException.badRequest("INVALID_REQUEST", "The opening window must close before the showtime starts",
                    Map.of("fields", List.of("opensAt", "openingWindowSeconds")));
        }
        if (holds.existsByShowtimeId(showtimeId)) {
            throw ApiException.conflict("SHOWTIME_HAS_HOLDS",
                    "Seats of this showtime were already held; only an untouched showtime can be protected",
                    Map.of("showtimeId", showtimeId));
        }
        return admissions.createQueue(showtimeId, opensAt, openingWindow, now);
    }
}
