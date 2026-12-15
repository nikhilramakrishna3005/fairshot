package com.moviebooking.booking;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.moviebooking.admission.AdmissionQueue;
import com.moviebooking.admission.AdmissionService;
import com.moviebooking.admission.AdmissionService.Allocation;
import com.moviebooking.config.ResourceNotFoundException;
import com.moviebooking.theater.TheaterService;

/**
 * One allocation pass for one protected showtime, in its own short transaction: lock the queue row
 * (lock order step 2; the showtime row is not needed), count the stored-AVAILABLE seats, then let
 * the admission service draw, forfeit and admit. Protected holds change AVAILABLE seats only while
 * holding the same queue lock, so the count cannot change during the pass.
 */
@Service
public class AdmissionAllocator {

    private final AdmissionService admissions;
    private final ShowSeatRepository showSeats;
    private final TheaterService theaterService;
    private final Clock clock;
    private final String lockTimeout;

    public AdmissionAllocator(AdmissionService admissions, ShowSeatRepository showSeats, TheaterService theaterService,
            Clock clock,
            @Value("${booking.lock-timeout}") Duration lockTimeout) {
        this.admissions = admissions;
        this.showSeats = showSeats;
        this.theaterService = theaterService;
        this.clock = clock;
        this.lockTimeout = lockTimeout.toMillis() + "ms";
    }

    @Transactional
    public Allocation allocate(long queueId) {
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        showSeats.setLocalLockTimeout(lockTimeout);
        AdmissionQueue queue = admissions.lockQueueById(queueId).orElseThrow(ResourceNotFoundException::new);
        // A started or cancelled showtime gets no new admissions (eligibility, fairness model §5.4);
        // the pass still draws and forfeits, so entry states stay accurate.
        long available = theaterService.getShowtime(queue.getShowtimeId()).isOpenForHoldsAt(now)
                ? showSeats.countByShowtimeIdAndStatus(queue.getShowtimeId(), ShowSeatStatus.AVAILABLE)
                : 0;
        return admissions.allocate(queue, available, now);
    }
}
