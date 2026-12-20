package com.moviebooking.booking;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.moviebooking.admission.AdmissionQueue;
import com.moviebooking.admission.AdmissionService;
import com.moviebooking.admission.AdmissionService.Allocation;
import com.moviebooking.admission.EntryStatus;
import com.moviebooking.admission.QueueEntry;
import com.moviebooking.config.ResourceNotFoundException;
import com.moviebooking.theater.Showtime;
import com.moviebooking.theater.TheaterService;

/**
 * One allocation pass for one protected showtime (fairness model §5.1 and §6.3). Lock order is the
 * showtime row, the queue row, then every entry by id, then expired holds by id, then the seats by
 * seat_id. The showtime comes first although this pass never changes it: taking a seat back and
 * offering it again updates the seat row twice, and PostgreSQL then rechecks the seat's foreign key
 * with a lock on the showtime. Taken that late, it deadlocks with holds, offer acceptance and
 * cancellation, which lock the showtime before the queue (conflict C9).
 *
 * <p>Correctness does not depend on the scheduler interval. A released seat stays unclaimable
 * until this pass offers it or, when nobody is eligible, returns it to AVAILABLE under the queue
 * lock.
 */
@Service
public class AdmissionAllocator {

    private final AdmissionService admissions;
    private final ShowSeatRepository showSeats;
    private final SeatHoldRepository holds;
    private final TheaterService theaterService;
    private final Clock clock;
    private final Duration offerTtl;
    private final String lockTimeout;

    public AdmissionAllocator(AdmissionService admissions, ShowSeatRepository showSeats, SeatHoldRepository holds,
            TheaterService theaterService, Clock clock,
            @Value("${fairshot.offer.ttl}") Duration offerTtl,
            @Value("${booking.lock-timeout}") Duration lockTimeout) {
        this.admissions = admissions;
        this.showSeats = showSeats;
        this.holds = holds;
        this.theaterService = theaterService;
        this.clock = clock;
        this.offerTtl = offerTtl;
        this.lockTimeout = lockTimeout.toMillis() + "ms";
    }

    @Transactional
    public Allocation allocate(long queueId) {
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        showSeats.setLocalLockTimeout(lockTimeout);
        theaterService.lockShowtime(admissions.showtimeOfQueue(queueId).orElseThrow(ResourceNotFoundException::new));
        AdmissionQueue queue = admissions.lockQueueById(queueId).orElseThrow(ResourceNotFoundException::new);
        if (queue.isClosed()) {
            return new Allocation(false, 0, 0, 0);
        }
        List<QueueEntry> entries = admissions.lockEntries(queue.getId());
        boolean drawnNow = admissions.draw(queue, now);
        int forfeited = reallocate(queue, entries, now);
        Showtime showtime = theaterService.getShowtime(queue.getShowtimeId());
        long available = showtime.isOpenForHoldsAt(now)
                ? showSeats.countByShowtimeIdAndStatus(queue.getShowtimeId(), ShowSeatStatus.AVAILABLE) : 0;
        Allocation issued = admissions.admitWaiting(queue, available, now);
        return new Allocation(drawnNow, forfeited, issued.admitted(), issued.outstanding());
    }

    /**
     * Expires holds and offers, then offers each RELEASED seat to the next eligible entry. Seats
     * left over when nobody is eligible return to AVAILABLE. Before the draw, released seats wait:
     * nobody has a rank yet, so they are not offered and not made public.
     */
    private int reallocate(AdmissionQueue queue, List<QueueEntry> entries, Instant now) {
        long showtimeId = queue.getShowtimeId();
        List<SeatHold> expiredHolds = holds.lockExpiredActive(showtimeId, now);
        Set<UUID> expiredHoldIds = new HashSet<>();
        expiredHolds.forEach(hold -> expiredHoldIds.add(hold.getId()));
        List<ShowSeat> seats = showSeats.lockReallocationInventory(showtimeId);

        for (ShowSeat seat : seats) {
            if (seat.storedStatus() == ShowSeatStatus.HELD && expiredHoldIds.contains(seat.getHoldId())) {
                seat.releaseToPool();
            } else if (seat.storedStatus() == ShowSeatStatus.OFFERED && !seat.isOfferLiveAt(now)) {
                seat.endOffer();
            }
        }
        expiredHolds.forEach(SeatHold::expire);

        Set<Long> liveOffers = new HashSet<>();
        for (ShowSeat seat : seats) {
            if (seat.isOfferLiveAt(now)) {
                liveOffers.add(seat.getOfferEntryId());
            }
        }
        int forfeited = 0;
        for (QueueEntry entry : entries) {
            boolean offered = liveOffers.contains(entry.getId());
            if (entry.getStatus() == EntryStatus.OFFERED && !offered) {
                admissions.forfeitEntry(entry);
                forfeited++;
            } else if (entry.getStatus() == EntryStatus.ADMITTED && !entry.hasLiveAdmissionAt(now) && !offered) {
                admissions.forfeitEntry(entry);
                forfeited++;
            }
        }
        if (queue.isDrawn()) {
            offerReleased(queue, entries, seats, liveOffers, now);
        }
        return forfeited;
    }

    private void offerReleased(AdmissionQueue queue, List<QueueEntry> entries, List<ShowSeat> seats,
            Set<Long> liveOffers, Instant now) {
        Showtime showtime = theaterService.getShowtime(queue.getShowtimeId());
        if (!showtime.isOpenForHoldsAt(now)) {
            return;
        }
        long available = showSeats.countByShowtimeIdAndStatus(queue.getShowtimeId(), ShowSeatStatus.AVAILABLE);
        List<QueueEntry> eligible = new ArrayList<>();
        for (QueueEntry entry : entries) {
            if (entry.getRank() == null || liveOffers.contains(entry.getId())) {
                continue;
            }
            if (entry.getStatus() == EntryStatus.WAITING
                    || (entry.getStatus() == EntryStatus.ADMITTED && available == 0 && entry.hasLiveAdmissionAt(now))) {
                eligible.add(entry);
            }
        }
        eligible.sort(Comparator.comparing(QueueEntry::getRank));

        List<ShowSeat> released = seats.stream().filter(seat -> seat.storedStatus() == ShowSeatStatus.RELEASED).toList();
        int next = 0;
        for (ShowSeat seat : released) {
            if (next >= eligible.size()) {
                break;
            }
            QueueEntry entry = eligible.get(next++);
            seat.offerTo(entry.getId(), now.plus(offerTtl));
            if (entry.getStatus() == EntryStatus.WAITING) {
                admissions.markWaitingOffered(entry);
            }
        }
        // No eligible entry remains for the leftover seats (§6.4).
        if (next >= eligible.size()) {
            for (int i = next; i < released.size(); i++) {
                released.get(i).release();
            }
        }
    }
}
