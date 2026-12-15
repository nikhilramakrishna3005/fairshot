package com.moviebooking.admission;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

import org.junit.jupiter.api.Test;

class QueueEntryRulesTest {

    private static final Instant OPENS = Instant.parse("2026-11-02T12:00:00Z");
    private static final Duration WINDOW = Duration.ofSeconds(60);
    private static final Duration TTL = Duration.ofSeconds(120);

    private final AdmissionQueue queue = AdmissionQueue.open(10, OPENS, WINDOW, OPENS);

    @Test
    void joiningBeforeTheWindowClosesIsOpeningBandAndAtTheCloseIsLate() {
        assertThat(QueueEntry.join(queue, 1, OPENS.plus(WINDOW).minusNanos(1000), null).getBand())
                .isEqualTo(EntryBand.OPENING);
        assertThat(QueueEntry.join(queue, 1, OPENS.plus(WINDOW), null).getBand()).isEqualTo(EntryBand.LATE);
    }

    @Test
    void queueAcceptsJoinsFromOpeningAndIsDrawnOnlyOnceAfterTheWindow() {
        assertThat(queue.acceptsJoinsAt(OPENS.minusNanos(1000))).isFalse();
        assertThat(queue.acceptsJoinsAt(OPENS)).isTrue();
        assertThat(queue.isDrawDueAt(OPENS.plus(WINDOW).minusNanos(1000))).isFalse();
        assertThatThrownBy(() -> queue.markDrawn(OPENS)).isInstanceOf(IllegalStateException.class);

        queue.markDrawn(OPENS.plus(WINDOW));

        assertThat(queue.isDrawn()).isTrue();
        assertThat(queue.isDrawDueAt(OPENS.plus(WINDOW))).isFalse();
    }

    @Test
    void anUnrankedEntryCannotBeAdmitted() {
        QueueEntry entry = QueueEntry.join(queue, 1, OPENS, null);

        assertThatThrownBy(() -> entry.admit(UUID.randomUUID(), OPENS, TTL)).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void admissionIsLiveUntilItsExpiryExclusive() {
        QueueEntry entry = admitted();
        Instant expiry = OPENS.plus(TTL);

        assertThat(entry.hasLiveAdmissionAt(expiry.minusNanos(1000))).isTrue();
        assertThat(entry.hasLiveAdmissionAt(expiry)).isFalse();
        assertThat(entry.effectiveStatusAt(expiry)).isEqualTo(EntryStatus.FORFEITED);
        assertThatThrownBy(() -> entry.consume(expiry)).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void anAdmissionIsConsumedOnceAndCannotThenBeForfeitedOrReadmitted() {
        QueueEntry entry = admitted();
        entry.consume(OPENS.plusSeconds(10));

        assertThat(entry.getStatus()).isEqualTo(EntryStatus.CONSUMED);
        assertThatThrownBy(() -> entry.consume(OPENS.plusSeconds(11))).isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(entry::forfeit).isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> entry.admit(UUID.randomUUID(), OPENS, TTL)).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void aForfeitedEntryIsNeverAdmittedAgain() {
        QueueEntry entry = admitted();
        entry.forfeit();

        assertThatThrownBy(() -> entry.admit(UUID.randomUUID(), OPENS, TTL)).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void anOfferIsAcceptedOnceAndAnExpiredOfferForfeits() {
        QueueEntry offered = QueueEntry.join(queue, 2, OPENS, null);
        offered.assignRank(2);
        offered.markOffered();
        offered.consumeOffer(OPENS.plusSeconds(5));

        assertThat(offered.getStatus()).isEqualTo(EntryStatus.CONSUMED);
        assertThat(offered.getAdmissionId()).isNull();

        QueueEntry expired = QueueEntry.join(queue, 3, OPENS, null);
        expired.assignRank(3);
        expired.markOffered();
        expired.forfeitOffer();
        assertThat(expired.getStatus()).isEqualTo(EntryStatus.FORFEITED);
        assertThatThrownBy(() -> expired.markOffered()).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void acceptingAFallbackOfferConsumesALiveAdmission() {
        QueueEntry entry = admitted();
        entry.consumeOffer(OPENS.plusSeconds(5));

        assertThat(entry.getStatus()).isEqualTo(EntryStatus.CONSUMED);
        assertThat(entry.getAdmissionId()).isNotNull();
        assertThatThrownBy(() -> entry.consume(OPENS.plusSeconds(6))).isInstanceOf(IllegalStateException.class);
    }

    private static QueueEntry admitted() {
        QueueEntry entry = QueueEntry.join(AdmissionQueue.open(10, OPENS, WINDOW, OPENS), 1, OPENS, null);
        entry.assignRank(1);
        entry.admit(UUID.randomUUID(), OPENS, TTL);
        return entry;
    }
}
