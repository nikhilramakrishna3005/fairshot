package com.moviebooking.booking;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.stream.Collectors;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.moviebooking.admission.AdmissionService;
import com.moviebooking.theater.SeatCategory;
import com.moviebooking.theater.Showtime;
import com.moviebooking.theater.ShowtimeStatus;
import com.moviebooking.theater.TheaterService;

/**
 * Builds the seat map of a showtime with each seat's effective status at the current instant. On
 * a protected sale an expired hold's seat is shown as HELD, its stored status, because it can only
 * be reallocated by the server, never claimed directly (fairness model §6.2, D26).
 */
@Service
public class SeatMapService {

    private final ShowSeatRepository showSeats;
    private final TheaterService theaterService;
    private final AdmissionService admissions;
    private final Clock clock;

    public SeatMapService(ShowSeatRepository showSeats, TheaterService theaterService, AdmissionService admissions,
            Clock clock) {
        this.showSeats = showSeats;
        this.theaterService = theaterService;
        this.admissions = admissions;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public SeatMap getSeatMap(long showtimeId) {
        Instant now = clock.instant();
        Showtime showtime = theaterService.getShowtime(showtimeId);
        boolean protectedSale = admissions.isProtected(showtimeId);
        Map<Long, ShowSeat> inventory = showSeats.findByShowtimeId(showtimeId).stream()
                .collect(Collectors.toMap(ShowSeat::getSeatId, Function.identity()));

        List<SeatMapEntry> seats = theaterService.getSeats(showtime.getScreenId()).stream()
                .filter(seat -> inventory.containsKey(seat.getId()))
                .map(seat -> {
                    ShowSeat showSeat = inventory.get(seat.getId());
                    return new SeatMapEntry(seat.getId(), seat.getRowLabel(), seat.getSeatNumber(),
                            seat.getCategory(), showSeat.getPrice(),
                            protectedSale ? showSeat.storedStatus() : showSeat.effectiveStatusAt(now));
                })
                .toList();
        return new SeatMap(showtimeId, showtime.getStatus(), showtime.getStartsAt(), seats,
                theaterService.getReservationDomain(showtimeId));
    }

    public record SeatMap(long showtimeId, ShowtimeStatus showtimeStatus, Instant startsAt,
            List<SeatMapEntry> seats, String reservationDomain) {
    }

    public record SeatMapEntry(long seatId, String rowLabel, int seatNumber, SeatCategory category,
            BigDecimal price, ShowSeatStatus status) {
    }
}
