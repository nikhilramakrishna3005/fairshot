package com.moviebooking.booking;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import com.moviebooking.admission.AdmissionService;

/**
 * Production trigger for allocation passes (D29). It only affects how soon draws and admissions
 * happen; every rule is re-checked against the Clock under lock. Tests turn it off with
 * {@code fairshot.allocator.enabled=false} and call {@link AdmissionAllocator} directly.
 */
@Component
@ConditionalOnProperty(name = "fairshot.allocator.enabled", havingValue = "true", matchIfMissing = true)
public class AdmissionAllocatorScheduler {

    private static final Logger log = LoggerFactory.getLogger(AdmissionAllocatorScheduler.class);

    private final AdmissionService admissions;
    private final AdmissionAllocator allocator;

    public AdmissionAllocatorScheduler(AdmissionService admissions, AdmissionAllocator allocator) {
        this.admissions = admissions;
        this.allocator = allocator;
    }

    @Scheduled(fixedDelayString = "${fairshot.allocator.interval}")
    public void run() {
        for (long queueId : admissions.queuesNeedingAllocation()) {
            try {
                allocator.allocate(queueId);
            } catch (RuntimeException ex) {
                // One busy or failing queue must not stop the others; the next pass retries it.
                log.warn("Allocation pass for queue {} failed: {}", queueId, ex.toString());
            }
        }
    }
}
