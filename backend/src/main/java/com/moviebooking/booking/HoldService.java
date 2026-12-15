package com.moviebooking.booking;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;

import org.hibernate.exception.ConstraintViolationException;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.moviebooking.admission.AdmissionQueue;
import com.moviebooking.admission.AdmissionService;
import com.moviebooking.admission.QueueEntry;
import com.moviebooking.config.ApiException;
import com.moviebooking.config.ResourceNotFoundException;
import com.moviebooking.payment.PaymentAttemptService;
import com.moviebooking.security.AccessPolicy;
import com.moviebooking.security.AuthenticatedUser;
import com.moviebooking.theater.Showtime;
import com.moviebooking.theater.TheaterService;

/**
 * Creates, reads and releases seat holds (docs/architecture.md §5). Creating a hold locks the
 * showtime row first so it cannot race a cancellation, then the customer's seat_hold row, then
 * show_seat rows in ascending seat_id order, waiting at most {@code booking.lock-timeout}.
 *
 * <p>On a protected showtime (one with an admission queue) the order is showtime, queue row, the
 * admission's queue entry, the customer's seat_hold row, then the seat (docs/fairness-model.md
 * §7.2), and only one stored-AVAILABLE seat can be held.
 */
@Service
public class HoldService {

    public static final int MAX_SEATS_PER_HOLD = 10;

    static final String ONE_ACTIVE_HOLD_INDEX = "seat_hold_one_active_per_customer_showtime_uk";

    private final SeatHoldRepository holds;
    private final ShowSeatRepository showSeats;
    private final BookingRepository bookings;
    private final TheaterService theaterService;
    private final PaymentAttemptService payments;
    private final AdmissionService admissions;
    private final Clock clock;
    private final Duration holdTtl;
    private final String lockTimeout;

    public HoldService(SeatHoldRepository holds, ShowSeatRepository showSeats, BookingRepository bookings,
            TheaterService theaterService, PaymentAttemptService payments, AdmissionService admissions, Clock clock,
            @Value("${booking.hold-ttl}") Duration holdTtl, @Value("${booking.lock-timeout}") Duration lockTimeout) {
        this.holds = holds;
        this.showSeats = showSeats;
        this.bookings = bookings;
        this.theaterService = theaterService;
        this.payments = payments;
        this.admissions = admissions;
        this.clock = clock;
        this.holdTtl = holdTtl;
        this.lockTimeout = lockTimeout.toMillis() + "ms";
    }

    /**
     * Holds all requested seats or none. Failures roll back the whole transaction, including the
     * expiry of a stale hold, so a rejected request changes nothing.
     */
    @Transactional
    public HoldResult createHold(AuthenticatedUser customer, long showtimeId, List<Long> seatIds, UUID admissionId) {
        Set<Long> requested = validateSelection(seatIds);
        // timestamptz stores microseconds; truncating keeps the returned expiry identical to the stored one.
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);

        showSeats.setLocalLockTimeout(lockTimeout);
        // Showtime lock first so a concurrent cancellation cannot commit between this check and the insert.
        Showtime showtime = theaterService.lockShowtime(showtimeId);
        if (!showtime.isOpenForHoldsAt(now)) {
            throw ApiException.conflict("SHOWTIME_CLOSED", "The showtime has started or was cancelled",
                    Map.of("showtimeId", showtimeId));
        }

        Optional<AdmissionQueue> queue = admissions.lockQueue(showtimeId);
        if (queue.isPresent()) {
            return createProtectedHold(customer, showtimeId, requested, queue.get(), admissionId, now);
        }
        if (admissionId != null) {
            throw ApiException.badRequest("ADMISSION_NOT_APPLICABLE",
                    "This showtime is not a protected sale; holds need no admission", Map.of("showtimeId", showtimeId));
        }

        // Lock order step 1: the customer's ACTIVE hold row for this showtime, if any.
        UUID staleHoldId = null;
        Optional<SeatHold> existing = holds.lockActiveHold(customer.id(), showtimeId);
        if (existing.isPresent()) {
            SeatHold active = existing.get();
            if (!active.isExpiredAt(now)) {
                throw ApiException.conflict("ACTIVE_HOLD_EXISTS",
                        "You already have an active hold for this showtime; release it or let it expire",
                        Map.of("holdId", active.getId(), "expiresAt", active.getExpiresAt()));
            }
            // The partial unique index admits the new ACTIVE hold only after this UPDATE reaches the
            // database. Hibernate orders INSERTs before UPDATEs within one flush, so flush explicitly
            // instead of relying on the auto-flush that the next native query happens to trigger.
            active.expire();
            holds.saveAndFlush(active);
            staleHoldId = active.getId();
        }

        // Lock order step 2: seat rows in ascending seat_id order.
        List<ShowSeat> locked = staleHoldId == null
                ? showSeats.lockSeats(showtimeId, requested)
                : showSeats.lockSeatsAndStaleHold(showtimeId, requested, staleHoldId);

        Map<Long, ShowSeat> requestedSeats = new LinkedHashMap<>();
        for (ShowSeat seat : locked) {
            if (staleHoldId != null && seat.isHeldBy(staleHoldId)) {
                seat.release();
            }
            if (requested.contains(seat.getSeatId())) {
                requestedSeats.put(seat.getSeatId(), seat);
            }
        }

        Set<Long> unknown = new TreeSet<>(requested);
        unknown.removeAll(requestedSeats.keySet());
        if (!unknown.isEmpty()) {
            throw ApiException.badRequest("INVALID_SEATS", "Some seats do not exist for this showtime",
                    Map.of("seatIds", List.copyOf(unknown)));
        }

        List<Long> unavailable = requestedSeats.values().stream()
                .filter(seat -> seat.effectiveStatusAt(now) != ShowSeatStatus.AVAILABLE)
                .map(ShowSeat::getSeatId)
                .toList();
        if (!unavailable.isEmpty()) {
            throw ApiException.conflict("SEATS_UNAVAILABLE", "Some seats are already held or booked",
                    Map.of("seatIds", unavailable));
        }

        SeatHold hold = SeatHold.activate(customer.id(), showtimeId, now, now.plus(holdTtl));
        insert(hold);
        requestedSeats.values().forEach(seat -> seat.hold(hold.getId(), hold.getExpiresAt()));

        return toHoldResult(hold, List.copyOf(requestedSeats.keySet()), hold.getStatus());
    }

    /**
     * Protected sale (D6, D25): the admission is consumed in this transaction only after the hold
     * and its seat are written, so any failure rolls everything back and leaves the admission
     * usable. Only a seat whose stored status is AVAILABLE can be claimed. An expired hold, a
     * RELEASED seat and an OFFERED seat are refused (fairness model §6.2). The customer's own
     * expired hold is moved to RELEASED, not AVAILABLE. A live fallback offer on this entry is
     * returned to RELEASED in the same transaction (D24).
     */
    private HoldResult createProtectedHold(AuthenticatedUser customer, long showtimeId, Set<Long> requested,
            AdmissionQueue queue, UUID admissionId, Instant now) {
        if (admissionId == null) {
            throw new ApiException(HttpStatus.FORBIDDEN, "ADMISSION_REQUIRED",
                    "This showtime is a protected sale; join its queue and hold with your admission", null);
        }
        if (requested.size() != 1) {
            throw ApiException.badRequest("PROTECTED_SALE_ONE_SEAT", "A protected sale allows one seat per hold",
                    Map.of("maxSeats", 1));
        }
        QueueEntry entry = admissions.lockAdmission(queue, admissionId, customer, now);
        Optional<SeatHold> existing = holds.lockActiveHold(customer.id(), showtimeId);
        UUID staleHoldId = null;
        if (existing.isPresent()) {
            SeatHold active = existing.get();
            if (!active.isExpiredAt(now)) {
                throw ApiException.conflict("ACTIVE_HOLD_EXISTS", "You already have a hold for this showtime",
                        Map.of("holdId", active.getId(), "expiresAt", active.getExpiresAt()));
            }
            active.expire();
            holds.saveAndFlush(active);
            staleHoldId = active.getId();
        }

        TreeSet<Long> toLock = new TreeSet<>(requested);
        if (staleHoldId != null) {
            showSeats.findByHoldIdOrderBySeatId(staleHoldId).forEach(seat -> toLock.add(seat.getSeatId()));
        }
        showSeats.findOfferedSeatIds(showtimeId, entry.getId()).forEach(toLock::add);
        List<ShowSeat> locked = showSeats.lockSeats(showtimeId, toLock);
        ShowSeat seat = locked.stream().filter(row -> requested.contains(row.getSeatId())).findFirst().orElse(null);
        if (seat == null) {
            throw ApiException.badRequest("INVALID_SEATS", "Some seats do not exist for this showtime",
                    Map.of("seatIds", List.copyOf(requested)));
        }
        if (staleHoldId != null) {
            UUID releasedHold = staleHoldId;
            locked.stream().filter(row -> row.isHeldBy(releasedHold)).forEach(ShowSeat::releaseToPool);
        }
        if (seat.storedStatus() != ShowSeatStatus.AVAILABLE) {
            throw ApiException.conflict("SEATS_UNAVAILABLE", "Some seats are already held or booked",
                    Map.of("seatIds", List.of(seat.getSeatId())));
        }

        HoldResult result = insertProtectedHold(customer, showtimeId, seat, entry.getId(), now);
        locked.stream()
                .filter(row -> row.storedStatus() == ShowSeatStatus.OFFERED && entry.getId().equals(row.getOfferEntryId()))
                .forEach(ShowSeat::endOffer);
        admissions.consume(entry, now);
        return result;
    }

    /** The seat is already locked. Joins the caller's transaction. */
    @Transactional(propagation = org.springframework.transaction.annotation.Propagation.MANDATORY)
    public HoldResult insertProtectedHold(AuthenticatedUser customer, long showtimeId, ShowSeat seat, long entryId,
            Instant now) {
        SeatHold hold = SeatHold.activateProtected(customer.id(), showtimeId, now, now.plus(holdTtl), entryId);
        insert(hold);
        seat.hold(hold.getId(), hold.getExpiresAt());
        return toHoldResult(hold, List.of(seat.getSeatId()), hold.getStatus());
    }

    /**
     * Current state of the caller's hold. Other customers' holds look nonexistent. The stored
     * expiry is not extended, and an overdue ACTIVE row is reported as EXPIRED without writing.
     */
    @Transactional(readOnly = true)
    public HoldResult getHold(AuthenticatedUser customer, UUID holdId) {
        Instant now = clock.instant();
        SeatHold hold = holds.findById(holdId).orElseThrow(ResourceNotFoundException::new);
        AccessPolicy.requireOwner(customer, hold.getCustomerId());
        List<Long> seatIds = seatsOf(hold);
        return toHoldResult(hold, seatIds, hold.effectiveStatusAt(now));
    }

    /**
     * Releases the caller's hold. Holds of other customers are reported as not found. Releasing a
     * hold that is already released or expired changes nothing.
     */
    @Transactional
    public void releaseHold(AuthenticatedUser customer, UUID holdId) {
        Instant now = clock.instant();
        showSeats.setLocalLockTimeout(lockTimeout);

        SeatHold hold = holds.lockById(holdId).orElseThrow(ResourceNotFoundException::new);
        AccessPolicy.requireOwner(customer, hold.getCustomerId());

        switch (hold.getStatus()) {
            case RELEASED, EXPIRED -> {
            }
            case CONVERTED -> throw ApiException.conflict("HOLD_CONVERTED",
                    "The hold was already converted into a booking", Map.of("holdId", holdId));
            case ACTIVE -> {
                // Checked under the hold lock, which every payment transaction also takes first.
                payments.findInFlight(holdId).ifPresent(inFlight -> {
                    throw ApiException.conflict("PAYMENT_IN_PROGRESS",
                            "The hold cannot be released while its payment is in progress or unresolved",
                            Map.of("paymentId", inFlight.id()));
                });
                // A protected release moves seats to RELEASED and does not lock the queue (C1).
                // The entry stays CONSUMED: releasing is not a second turn (D17).
                List<ShowSeat> owned = showSeats.lockHeldBy(hold.getShowtimeId(), holdId);
                if (hold.isProtected()) {
                    owned.forEach(ShowSeat::releaseToPool);
                } else {
                    owned.forEach(ShowSeat::release);
                }
                if (hold.isExpiredAt(now)) {
                    hold.expire();
                } else {
                    hold.release();
                }
            }
        }
    }

    /**
     * Seats currently tagged with this hold, or the booked seats if it was already converted.
     * Released and expired holds that no longer own inventory return an empty list.
     */
    private List<Long> seatsOf(SeatHold hold) {
        List<Long> held = showSeats.findByHoldIdOrderBySeatId(hold.getId()).stream().map(ShowSeat::getSeatId).toList();
        if (!held.isEmpty() || hold.getStatus() != HoldStatus.CONVERTED) {
            return held;
        }
        return bookings.findByHoldId(hold.getId())
                .map(booking -> showSeats.findByBookingIdOrderBySeatId(booking.getId()).stream()
                        .map(ShowSeat::getSeatId).toList())
                .orElse(List.of());
    }

    private static Set<Long> validateSelection(List<Long> seatIds) {
        if (seatIds == null || seatIds.isEmpty() || seatIds.size() > MAX_SEATS_PER_HOLD) {
            throw ApiException.badRequest("INVALID_REQUEST",
                    "Select between 1 and " + MAX_SEATS_PER_HOLD + " seats", null);
        }
        Set<Long> unique = new HashSet<>();
        List<Long> duplicates = new ArrayList<>();
        for (Long seatId : seatIds) {
            if (seatId == null) {
                throw ApiException.badRequest("INVALID_REQUEST", "Seat ids must not be null", null);
            }
            if (!unique.add(seatId)) {
                duplicates.add(seatId);
            }
        }
        if (!duplicates.isEmpty()) {
            // Rejected rather than de-duplicated so client and server agree on what was requested.
            throw ApiException.badRequest("INVALID_REQUEST", "Seat ids must not repeat",
                    Map.of("duplicateSeatIds", duplicates.stream().distinct().sorted().toList()));
        }
        return unique;
    }

    /**
     * A concurrent request by the same customer can pass the lock step above before either hold
     * is committed; the partial unique index then rejects the second insert.
     */
    private void insert(SeatHold hold) {
        try {
            holds.saveAndFlush(hold);
        } catch (DataIntegrityViolationException ex) {
            if (ex.getCause() instanceof ConstraintViolationException violation
                    && ONE_ACTIVE_HOLD_INDEX.equals(violation.getConstraintName())) {
                throw ApiException.conflict("ACTIVE_HOLD_EXISTS",
                        "You already have an active hold for this showtime; release it or let it expire", null);
            }
            throw ex;
        }
    }

    private HoldResult toHoldResult(SeatHold hold, List<Long> seatIds, HoldStatus status) {
        return new HoldResult(hold.getId(), hold.getShowtimeId(), seatIds, status, hold.getExpiresAt(),
                theaterService.getReservationDomain(hold.getShowtimeId()));
    }

    public record HoldResult(UUID holdId, long showtimeId, List<Long> seatIds, HoldStatus status,
            Instant expiresAt, String reservationDomain) {
    }
}
