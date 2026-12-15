package com.moviebooking.visa;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;

import com.fasterxml.jackson.annotation.JsonProperty;

/** Read-model DTOs for {@code /api/visa/**}. */
final class VisaDtos {

    private VisaDtos() {
    }

    record CategoryView(long categoryId, String code, String name, String disclaimer, String reservationDomain) {
    }

    record ConsulateView(long consulateId, String name, String city, String stateCode, String timeZone,
            String address, String disclaimer, String reservationDomain) {
    }

    record FeeView(BigDecimal amount, String currency) {
    }

    record CategoryRef(long id, String code, String name) {
    }

    record ConsulateRef(long id, String name, String timeZone) {
    }

    record SlotView(long slotId, ConsulateRef consulate, CategoryRef category, Instant startsAt, Instant endsAt,
            String localStartsAt, String localEndsAt, String timeZone, int capacity, FeeView fee,
            @JsonProperty("protected") boolean protectedSale, String disclaimer, String reservationDomain) {
    }

    record InventoryUnit(long seatId, String label, String status, BigDecimal fee) {
    }

    record InventoryView(long slotId, List<InventoryUnit> units, String disclaimer, String reservationDomain) {
    }
}
