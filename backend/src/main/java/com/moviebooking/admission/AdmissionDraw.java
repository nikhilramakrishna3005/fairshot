package com.moviebooking.admission;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.random.RandomGenerator;

/** The randomized draw for opening-window entries (D3), kept pure so it can be tested in isolation. */
final class AdmissionDraw {

    private AdmissionDraw() {
    }

    /**
     * Returns the entry ids in rank order. Ids are sorted first, so the result depends only on the
     * set of entries and the generator's state, not on the order the database returned them in.
     */
    static List<Long> rankOrder(List<Long> entryIds, RandomGenerator random) {
        List<Long> order = new ArrayList<>(entryIds);
        Collections.sort(order);
        Collections.shuffle(order, random);
        return order;
    }
}
