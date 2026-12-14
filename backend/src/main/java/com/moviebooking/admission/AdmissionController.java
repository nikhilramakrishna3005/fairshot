package com.moviebooking.admission;

import java.util.UUID;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.moviebooking.admission.AdmissionService.AdmissionView;
import com.moviebooking.admission.AdmissionService.EntryView;
import com.moviebooking.admission.AdmissionService.JoinResult;
import com.moviebooking.admission.AdmissionService.QueueView;
import com.moviebooking.security.AuthenticatedUser;

/**
 * Customers join a protected showtime's queue and read their position and admission. There is no
 * endpoint to request an admission: only the server-side allocator issues them.
 */
@RestController
@RequestMapping("/api")
public class AdmissionController {

    private final AdmissionService admissionService;

    public AdmissionController(AdmissionService admissionService) {
        this.admissionService = admissionService;
    }

    @GetMapping("/showtimes/{showtimeId}/queue")
    public QueueView queue(@PathVariable long showtimeId) {
        return admissionService.queueInfo(showtimeId);
    }

    /** 201 for a new entry, 200 with the existing entry when the customer already joined. */
    @PostMapping("/showtimes/{showtimeId}/queue")
    public ResponseEntity<EntryView> join(@AuthenticationPrincipal AuthenticatedUser customer,
            @PathVariable long showtimeId) {
        JoinResult result = admissionService.join(customer, showtimeId);
        return ResponseEntity.status(result.created() ? HttpStatus.CREATED : HttpStatus.OK).body(result.entry());
    }

    @GetMapping("/showtimes/{showtimeId}/queue/me")
    public EntryView myEntry(@AuthenticationPrincipal AuthenticatedUser customer, @PathVariable long showtimeId) {
        return admissionService.myEntry(customer, showtimeId);
    }

    @GetMapping("/admissions/{admissionId}")
    public AdmissionView admission(@AuthenticationPrincipal AuthenticatedUser customer,
            @PathVariable UUID admissionId) {
        return admissionService.admission(customer, admissionId);
    }
}
