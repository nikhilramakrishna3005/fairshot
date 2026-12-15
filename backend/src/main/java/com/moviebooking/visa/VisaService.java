package com.moviebooking.visa;

import java.time.Clock;
import java.time.LocalDate;
import java.util.List;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.moviebooking.booking.SeatMapService;
import com.moviebooking.booking.SeatMapService.SeatMap;
import com.moviebooking.booking.SeatMapService.SeatMapEntry;
import com.moviebooking.config.ResourceNotFoundException;
import com.moviebooking.visa.VisaDtos.CategoryView;
import com.moviebooking.visa.VisaDtos.ConsulateView;
import com.moviebooking.visa.VisaDtos.InventoryUnit;
import com.moviebooking.visa.VisaDtos.InventoryView;
import com.moviebooking.visa.VisaDtos.SlotView;

/** Visa read façade: VISA-domain rows only; movie showtimes look nonexistent here. */
@Service
@Transactional(readOnly = true)
public class VisaService {

    private final VisaQueryRepository queries;
    private final SeatMapService seatMaps;
    private final Clock clock;

    public VisaService(VisaQueryRepository queries, SeatMapService seatMaps, Clock clock) {
        this.queries = queries;
        this.seatMaps = seatMaps;
        this.clock = clock;
    }

    public List<CategoryView> listCategories() {
        return queries.findCategories();
    }

    public List<ConsulateView> listConsulates() {
        return queries.findConsulates();
    }

    public List<SlotView> listSlots(long consulateId, long categoryId, LocalDate date) {
        if (!queries.consulateExists(consulateId) || !queries.categoryExists(categoryId)) {
            throw new ResourceNotFoundException();
        }
        return queries.findSlots(consulateId, categoryId, date, clock.instant());
    }

    public SlotView getSlot(long slotId) {
        return queries.findSlot(slotId, clock.instant()).orElseThrow(ResourceNotFoundException::new);
    }

    public InventoryView getInventory(long slotId) {
        if (!queries.isVisaSlot(slotId)) {
            throw new ResourceNotFoundException();
        }
        SeatMap map = seatMaps.getSeatMap(slotId);
        List<InventoryUnit> units = map.seats().stream()
                .map(VisaService::unit)
                .toList();
        return new InventoryView(slotId, units, VisaCopy.DISCLAIMER, VisaCopy.RESERVATION_DOMAIN);
    }

    private static InventoryUnit unit(SeatMapEntry seat) {
        return new InventoryUnit(seat.seatId(), seat.rowLabel() + seat.seatNumber(), seat.status().name(),
                seat.price());
    }
}
