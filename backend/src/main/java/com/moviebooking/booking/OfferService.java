package com.moviebooking.booking;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeSet;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.moviebooking.admission.AdmissionQueue;
import com.moviebooking.admission.AdmissionService;
import com.moviebooking.admission.EntryStatus;
import com.moviebooking.admission.QueueEntry;
import com.moviebooking.booking.HoldService.HoldResult;
import com.moviebooking.config.ApiException;
import com.moviebooking.config.ResourceNotFoundException;
import com.moviebooking.security.AuthenticatedUser;
import com.moviebooking.theater.Showtime;
import com.moviebooking.theater.TheaterService;

/**
 * Reads and accepts the caller's exclusive offer (fairness model §6.5). Acceptance creates the
 * one-seat hold, moves the seat to HELD and consumes the entry in one transaction. Lock order is
 * showtime, queue, the one entry, the customer's hold, then seats by seat_id.
 */
@Service
public class OfferService {

    private final AdmissionService admissions;
    private final HoldService holds;
    private final SeatHoldRepository holdRows;
    private final ShowSeatRepository showSeats;
    private final TheaterService theaterService;
    private final Clock clock;
    private final String lockTimeout;

    public OfferService(AdmissionService admissions, HoldService holds, SeatHoldRepository holdRows,
            ShowSeatRepository showSeats, TheaterService theaterService, Clock clock,
            @Value("${booking.lock-timeout}") Duration lockTimeout) {
        this.admissions = admissions;
        this.holds = holds;
        this.holdRows = holdRows;
        this.showSeats = showSeats;
        this.theaterService = theaterService;
        this.clock = clock;
        this.lockTimeout = lockTimeout.toMillis() + "ms";
    }

    /** No row locks: a missing or expired offer is the same 404 as someone else's. */
    @Transactional(readOnly = true)
    public OfferView myOffer(AuthenticatedUser customer, long showtimeId) {
        QueueEntry entry = admissions.requireEntry(showtimeId, customer.id());
        ShowSeat seat = liveOffer(showtimeId, entry.getId(), clock.instant()).orElseThrow(ResourceNotFoundException::new);
        return new OfferView(showtimeId, seat.getSeatId(), seat.getOfferExpiresAt(), entry.getStatus());
    }

    /**
     * The offer, the hold and the entry commit together or not at all (D9). A failure leaves the
     * offer in place. Consuming the offer ends a still-live admission on the same entry (D24).
     */
    @Transactional
    public HoldResult accept(AuthenticatedUser customer, long showtimeId) {
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        showSeats.setLocalLockTimeout(lockTimeout);
        Showtime showtime = theaterService.lockShowtime(showtimeId);
        if (!showtime.isOpenForHoldsAt(now)) {
            throw ApiException.conflict("SHOWTIME_CLOSED", "The showtime has started or was cancelled",
                    Map.of("showtimeId", showtimeId));
        }
        AdmissionQueue queue = admissions.lockQueue(showtimeId).orElseThrow(ResourceNotFoundException::new);
        QueueEntry entry = admissions.lockEntry(queue.getId(), customer.id()).orElseThrow(ResourceNotFoundException::new);
        if (entry.getStatus() == EntryStatus.CONSUMED) {
            throw ApiException.conflict("OFFER_ALREADY_USED", "This offer was already used for a hold",
                    Map.of("showtimeId", showtimeId));
        }
        List<Long> offeredIds = showSeats.findOfferedSeatIds(showtimeId, entry.getId());
        if (offeredIds.isEmpty()
                || (entry.getStatus() != EntryStatus.OFFERED && entry.getStatus() != EntryStatus.ADMITTED)) {
            throw new ResourceNotFoundException();
        }
        long offeredSeatId = offeredIds.getFirst();

        Optional<SeatHold> existing = holdRows.lockActiveHold(customer.id(), showtimeId);
        TreeSet<Long> seatIds = new TreeSet<>();
        seatIds.add(offeredSeatId);
        if (existing.isPresent()) {
            showSeats.findByHoldIdOrderBySeatId(existing.get().getId()).forEach(seat -> seatIds.add(seat.getSeatId()));
        }
        Map<Long, ShowSeat> locked = new LinkedHashMap<>();
        for (ShowSeat seat : showSeats.lockSeats(showtimeId, seatIds)) {
            locked.put(seat.getSeatId(), seat);
        }
        ShowSeat offered = locked.get(offeredSeatId);
        if (offered == null || !offered.isOfferLiveAt(now) || !entry.getId().equals(offered.getOfferEntryId())) {
            throw ApiException.conflict("OFFER_EXPIRED", "The offer has expired", Map.of("showtimeId", showtimeId));
        }
        if (existing.isPresent()) {
            SeatHold active = existing.get();
            if (!active.isExpiredAt(now)) {
                throw ApiException.conflict("ACTIVE_HOLD_EXISTS", "You already have a hold for this showtime",
                        Map.of("holdId", active.getId(), "expiresAt", active.getExpiresAt()));
            }
            active.expire();
            holdRows.saveAndFlush(active);
            locked.values().stream().filter(seat -> seat.isHeldBy(active.getId())).forEach(ShowSeat::releaseToPool);
        }

        HoldResult hold = holds.insertProtectedHold(customer, showtimeId, offered, entry.getId(), now);
        admissions.consumeOffer(entry, now);
        return hold;
    }

    private Optional<ShowSeat> liveOffer(long showtimeId, long entryId, Instant now) {
        return showSeats.findOffers(showtimeId, entryId).stream()
                .filter(seat -> seat.isOfferLiveAt(now))
                .findFirst();
    }

    public record OfferView(long showtimeId, long seatId, Instant expiresAt, EntryStatus entryStatus) {
    }
}
