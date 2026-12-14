package com.moviebooking.admission;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;
import java.util.stream.LongStream;

import org.junit.jupiter.api.Test;

class AdmissionDrawTest {

    private static final List<Long> ENTRIES = LongStream.rangeClosed(1, 50).boxed().toList();

    @Test
    void drawIsAPermutationOfTheEntries() {
        assertThat(AdmissionDraw.rankOrder(ENTRIES, new Random(7))).containsExactlyInAnyOrderElementsOf(ENTRIES);
    }

    @Test
    void sameSeedGivesTheSameRanksWhateverOrderTheDatabaseReturnedEntriesIn() {
        List<Long> reversed = new ArrayList<>(ENTRIES);
        Collections.reverse(reversed);

        assertThat(AdmissionDraw.rankOrder(reversed, new Random(7)))
                .containsExactlyElementsOf(AdmissionDraw.rankOrder(ENTRIES, new Random(7)));
    }

    @Test
    void differentSeedsGiveDifferentRanks() {
        assertThat(AdmissionDraw.rankOrder(ENTRIES, new Random(7)))
                .isNotEqualTo(AdmissionDraw.rankOrder(ENTRIES, new Random(8)));
    }

    @Test
    void drawDoesNotKeepArrivalOrder() {
        assertThat(AdmissionDraw.rankOrder(ENTRIES, new Random(7))).isNotEqualTo(ENTRIES);
    }
}
