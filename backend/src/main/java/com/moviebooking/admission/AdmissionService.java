package com.moviebooking.admission;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.random.RandomGenerator;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import com.moviebooking.config.ApiException;
import com.moviebooking.config.ResourceNotFoundException;
import com.moviebooking.security.AccessPolicy;
import com.moviebooking.security.AuthenticatedUser;
import com.moviebooking.theater.Showtime;
import com.moviebooking.theater.TheaterService;

/**
 * Queue registration, the randomized draw and database-backed admissions (docs/fairness-model.md
 * §4-§5). Methods marked MANDATORY join the calling booking transaction, which already holds the
 * locks that precede them in the global order (showtime, then this queue row, then entries).
 * Every change to a queue's entries happens under that queue's row lock.
 */
@Service
public class AdmissionService {

    private final AdmissionQueueRepository queues;
    private final QueueEntryRepository entries;
    private final TheaterService theaterService;
    private final Clock clock;
    private final RandomGenerator random;
    private final Duration admissionTtl;
    private final int maxOutstanding;
    private final String lockTimeout;

    public AdmissionService(AdmissionQueueRepository queues, QueueEntryRepository entries,
            TheaterService theaterService, Clock clock, RandomGenerator random,
            @Value("${fairshot.admission.ttl}") Duration admissionTtl,
            @Value("${fairshot.admission.max-outstanding}") int maxOutstanding,
            @Value("${booking.lock-timeout}") Duration lockTimeout) {
        if (maxOutstanding < 1) {
            throw new IllegalArgumentException("fairshot.admission.max-outstanding must be at least 1");
        }
        this.queues = queues;
        this.entries = entries;
        this.theaterService = theaterService;
        this.clock = clock;
        this.random = random;
        this.admissionTtl = admissionTtl;
        this.maxOutstanding = maxOutstanding;
        this.lockTimeout = lockTimeout.toMillis() + "ms";
    }

    // --- Protected sale setup ------------------------------------------------------------------

    /** Called with the showtime row locked, after the caller checked that no hold exists yet. */
    @Transactional(propagation = Propagation.MANDATORY)
    public QueueView createQueue(long showtimeId, Instant opensAt, Duration openingWindow, Instant now) {
        if (queues.existsByShowtimeId(showtimeId)) {
            throw ApiException.conflict("QUEUE_ALREADY_EXISTS", "This showtime is already a protected sale",
                    Map.of("showtimeId", showtimeId));
        }
        return QueueView.of(queues.saveAndFlush(AdmissionQueue.open(showtimeId, opensAt, openingWindow, now)));
    }

    @Transactional(readOnly = true)
    public boolean isProtected(long showtimeId) {
        return queues.existsByShowtimeId(showtimeId);
    }

    /** Lock order step 2. Empty for unprotected showtimes, which then keep FCFS behavior. */
    @Transactional(propagation = Propagation.MANDATORY)
    public Optional<AdmissionQueue> lockQueue(long showtimeId) {
        return queues.lockByShowtimeId(showtimeId);
    }

    // --- Customer endpoints -----------------------------------------------------------------------

    /**
     * Joins the showtime's queue once (D2). Repeating the call returns the existing entry in any
     * state, so a forfeited or consumed customer cannot rejoin (D27).
     */
    @Transactional
    public JoinResult join(AuthenticatedUser customer, long showtimeId) {
        Instant now = now();
        queues.setLocalLockTimeout(lockTimeout);
        Showtime showtime = theaterService.getShowtime(showtimeId);
        AdmissionQueue queue = queues.lockByShowtimeId(showtimeId).orElseThrow(ResourceNotFoundException::new);

        Optional<QueueEntry> existing = entries.findByQueueIdAndCustomerId(queue.getId(), customer.id());
        if (existing.isPresent()) {
            return new JoinResult(view(existing.get(), queue, now), false);
        }
        if (!showtime.isOpenForHoldsAt(now)) {
            throw ApiException.conflict("SHOWTIME_CLOSED", "The showtime has started or was cancelled",
                    Map.of("showtimeId", showtimeId));
        }
        if (queue.isClosed()) {
            throw ApiException.conflict("QUEUE_CLOSED", "The queue for this showtime is closed",
                    Map.of("showtimeId", showtimeId));
        }
        if (!queue.acceptsJoinsAt(now)) {
            throw ApiException.conflict("QUEUE_NOT_OPEN", "The queue for this showtime is not open yet",
                    Map.of("opensAt", queue.getOpensAt()));
        }
        // After the draw a new entry is ranked at once, behind everyone already ranked (D4).
        Integer rank = queue.isDrawn() ? entries.maxRank(queue.getId()) + 1 : null;
        QueueEntry entry = entries.saveAndFlush(QueueEntry.join(queue, customer.id(), now, rank));
        return new JoinResult(view(entry, queue, now), true);
    }

    @Transactional(readOnly = true)
    public QueueView queueInfo(long showtimeId) {
        return QueueView.of(queues.findByShowtimeId(showtimeId).orElseThrow(ResourceNotFoundException::new));
    }

    @Transactional(readOnly = true)
    public QueueEntry requireEntry(long showtimeId, long customerId) {
        AdmissionQueue queue = queues.findByShowtimeId(showtimeId).orElseThrow(ResourceNotFoundException::new);
        return entries.findByQueueIdAndCustomerId(queue.getId(), customerId).orElseThrow(ResourceNotFoundException::new);
    }

    @Transactional(readOnly = true)
    public EntryView myEntry(AuthenticatedUser customer, long showtimeId) {
        AdmissionQueue queue = queues.findByShowtimeId(showtimeId).orElseThrow(ResourceNotFoundException::new);
        QueueEntry entry = entries.findByQueueIdAndCustomerId(queue.getId(), customer.id())
                .orElseThrow(ResourceNotFoundException::new);
        return view(entry, queue, now());
    }

    /** Admissions of other customers look nonexistent. */
    @Transactional(readOnly = true)
    public AdmissionView admission(AuthenticatedUser customer, UUID admissionId) {
        QueueEntry entry = entries.findByAdmissionId(admissionId).orElseThrow(ResourceNotFoundException::new);
        AccessPolicy.requireOwner(customer, entry.getCustomerId());
        return new AdmissionView(entry.getAdmissionId(), entry.getShowtimeId(), entry.effectiveStatusAt(now()),
                entry.getAdmissionExpiresAt());
    }

    // --- Hold path (booking's protected hold transaction) ---------------------------------------

    /**
     * Lock order step 3: the admission's entry. Unknown ids, other customers' admissions and
     * admissions for another showtime are refused identically, so nothing about them leaks.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public QueueEntry lockAdmission(AdmissionQueue queue, UUID admissionId, AuthenticatedUser customer, Instant now) {
        QueueEntry entry = entries.lockByAdmissionId(admissionId)
                .filter(e -> e.getCustomerId() == customer.id() && e.getShowtimeId() == queue.getShowtimeId())
                .orElseThrow(() -> new ApiException(HttpStatus.FORBIDDEN, "ADMISSION_INVALID",
                        "The admission is not valid for this customer and showtime", null));
        return switch (entry.effectiveStatusAt(now)) {
            case ADMITTED -> entry;
            case CONSUMED -> throw ApiException.conflict("ADMISSION_ALREADY_USED",
                    "This admission was already used for a hold", Map.of("admissionId", admissionId));
            case FORFEITED -> throw new ApiException(HttpStatus.FORBIDDEN, "ADMISSION_EXPIRED",
                    "The admission has expired", Map.of("expiresAt", entry.getAdmissionExpiresAt()));
            case WAITING, OFFERED, CLOSED -> throw new IllegalStateException(
                    "Entry " + entry.getId() + " is " + entry.getStatus() + " and has no admission");
        };
    }

    /** Only after the hold row and its seat have been written, in the same transaction (D6). */
    @Transactional(propagation = Propagation.MANDATORY)
    public void consume(QueueEntry entry, Instant now) {
        entry.consume(now);
    }

    /** Accepting an offer ends the entry's turn, including a still-live admission (D9, D24). */
    @Transactional(propagation = Propagation.MANDATORY)
    public void consumeOffer(QueueEntry entry, Instant now) {
        entry.consumeOffer(now);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void markWaitingOffered(QueueEntry entry) {
        entry.markOffered();
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public List<QueueEntry> lockEntries(long queueId) {
        return entries.lockAll(queueId);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public Optional<QueueEntry> lockEntry(long queueId, long customerId) {
        return entries.lockByCustomer(queueId, customerId);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void forfeitEntry(QueueEntry entry) {
        if (entry.getStatus() == EntryStatus.OFFERED) {
            entry.forfeitOffer();
        } else {
            entry.forfeit();
        }
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void closeEntry(QueueEntry entry) {
        entry.close();
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void closeQueue(AdmissionQueue queue) {
        queue.close();
    }

    // --- Allocator (booking's allocator transaction) -----------------------------------------------

    @Transactional(readOnly = true)
    public List<Long> queuesNeedingAllocation() {
        return queues.findIdsNeedingAllocation(now());
    }

    /** A queue never changes its showtime, so the allocator can read this before it holds any lock. */
    @Transactional(propagation = Propagation.MANDATORY)
    public Optional<Long> showtimeOfQueue(long queueId) {
        return queues.findShowtimeId(queueId);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public Optional<AdmissionQueue> lockQueueById(long queueId) {
        return queues.lockById(queueId);
    }

    /**
     * With the queue row and its entries locked: ranks opening-window entries once the window has
     * closed. The booking allocator forfeits and offers before it calls {@link #admitWaiting}.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean draw(AdmissionQueue queue, Instant now) {
        return drawIfDue(queue, now);
    }

    /**
     * Issues admissions in rank order. New admissions are bounded by both the cap and the
     * AVAILABLE seats, counting admissions already outstanding (D23). Forfeiture is the caller's
     * job, because an admitted entry with a live fallback offer must not be forfeited here.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public Allocation admitWaiting(AdmissionQueue queue, long availableSeats, Instant now) {
        if (!queue.isDrawn()) {
            return new Allocation(false, 0, 0, 0);
        }
        long queueId = queue.getId();
        long outstanding = entries.countByQueueIdAndStatus(queueId, EntryStatus.ADMITTED);
        long capacity = Math.max(0, Math.min(maxOutstanding - outstanding, availableSeats - outstanding));
        List<QueueEntry> admitted = capacity == 0 ? List.of() : entries.lockNextWaiting(queueId, (int) capacity);
        for (QueueEntry entry : admitted) {
            entry.admit(UUID.randomUUID(), now, admissionTtl);
        }
        entries.flush();
        return new Allocation(false, 0, admitted.size(), outstanding + admitted.size());
    }

    private boolean drawIfDue(AdmissionQueue queue, Instant now) {
        if (!queue.isDrawDueAt(now)) {
            return false;
        }
        List<QueueEntry> opening = entries.findUnrankedOpening(queue.getId());
        Map<Long, QueueEntry> byId = new HashMap<>();
        opening.forEach(entry -> byId.put(entry.getId(), entry));
        int rank = 0;
        for (Long id : AdmissionDraw.rankOrder(List.copyOf(byId.keySet()), random)) {
            byId.get(id).assignRank(++rank);
        }
        // Entries that joined after the window closed but before this draw ran follow in arrival order.
        for (QueueEntry late : entries.findUnrankedLate(queue.getId())) {
            late.assignRank(++rank);
        }
        queue.markDrawn(now);
        queues.saveAndFlush(queue);
        return true;
    }

    private EntryView view(QueueEntry entry, AdmissionQueue queue, Instant now) {
        // Stored status: an admission can be past its expiry while a fallback offer is still live,
        // and only the allocator may forfeit that entry (D24). The grant is omitted when the
        // admission itself is no longer live.
        EntryStatus status = entry.getStatus();
        Long position = status == EntryStatus.WAITING && entry.getRank() != null
                ? entries.countWaitingAhead(queue.getId(), entry.getRank()) + 1 : null;
        AdmissionGrant grant = entry.hasLiveAdmissionAt(now)
                ? new AdmissionGrant(entry.getAdmissionId(), entry.getAdmissionExpiresAt()) : null;
        return new EntryView(entry.getShowtimeId(), status, entry.getBand(), entry.getRank(), position,
                entry.getJoinedAt(), queue.isDrawn(), grant);
    }

    private Instant now() {
        return clock.instant().truncatedTo(ChronoUnit.MICROS);
    }

    public record QueueView(long showtimeId, Instant opensAt, Instant windowClosesAt, boolean drawCompleted) {
        static QueueView of(AdmissionQueue queue) {
            return new QueueView(queue.getShowtimeId(), queue.getOpensAt(), queue.getWindowClosesAt(), queue.isDrawn());
        }
    }

    /** {@code position} counts waiting entries ahead plus one; null before the draw ranks the entry. */
    public record EntryView(long showtimeId, EntryStatus status, EntryBand band, Integer rank, Long position,
            Instant joinedAt, boolean drawCompleted, AdmissionGrant admission) {
    }

    public record AdmissionGrant(UUID admissionId, Instant expiresAt) {
    }

    public record AdmissionView(UUID admissionId, long showtimeId, EntryStatus status, Instant expiresAt) {
    }

    public record JoinResult(EntryView entry, boolean created) {
    }

    public record Allocation(boolean drawn, int forfeited, int admitted, long outstanding) {
    }
}
