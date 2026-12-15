package com.moviebooking.booking;

import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import com.moviebooking.booking.HoldService.HoldResult;
import com.moviebooking.booking.OfferService.OfferView;
import com.moviebooking.security.AuthenticatedUser;

/** The caller's exclusive offer for one showtime. Offers are issued only by the allocator. */
@RestController
@RequestMapping("/api")
public class OfferController {

    private final OfferService offers;

    public OfferController(OfferService offers) {
        this.offers = offers;
    }

    @GetMapping("/showtimes/{showtimeId}/offer")
    public OfferView myOffer(@AuthenticationPrincipal AuthenticatedUser customer, @PathVariable long showtimeId) {
        return offers.myOffer(customer, showtimeId);
    }

    @PostMapping("/showtimes/{showtimeId}/offer")
    @ResponseStatus(HttpStatus.CREATED)
    public HoldResult accept(@AuthenticationPrincipal AuthenticatedUser customer, @PathVariable long showtimeId) {
        return offers.accept(customer, showtimeId);
    }
}
