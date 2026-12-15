package com.moviebooking.visa;

import java.time.LocalDate;
import java.util.List;

import org.springframework.format.annotation.DateTimeFormat;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.moviebooking.visa.VisaDtos.CategoryView;
import com.moviebooking.visa.VisaDtos.ConsulateView;
import com.moviebooking.visa.VisaDtos.InventoryView;
import com.moviebooking.visa.VisaDtos.SlotView;

/** Public visa discovery; anonymous GET access is granted in SecurityConfig. */
@RestController
@RequestMapping("/api/visa")
public class VisaController {

    private final VisaService visaService;

    public VisaController(VisaService visaService) {
        this.visaService = visaService;
    }

    @GetMapping("/categories")
    public List<CategoryView> categories() {
        return visaService.listCategories();
    }

    @GetMapping("/consulates")
    public List<ConsulateView> consulates() {
        return visaService.listConsulates();
    }

    @GetMapping("/slots")
    public List<SlotView> slots(@RequestParam long consulateId, @RequestParam long categoryId,
            @RequestParam @DateTimeFormat(iso = DateTimeFormat.ISO.DATE) LocalDate date) {
        return visaService.listSlots(consulateId, categoryId, date);
    }

    @GetMapping("/slots/{slotId}")
    public SlotView slot(@PathVariable long slotId) {
        return visaService.getSlot(slotId);
    }

    @GetMapping("/slots/{slotId}/inventory")
    public InventoryView inventory(@PathVariable long slotId) {
        return visaService.getInventory(slotId);
    }
}
