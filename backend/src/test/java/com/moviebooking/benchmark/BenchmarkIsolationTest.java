package com.moviebooking.benchmark;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;

/**
 * Workload labels (human, sniper bot, hoarder) live only in the benchmark-only {@code bench}
 * schema. Application code must never read them, or the fairness engine could treat accounts the
 * simulator calls bots differently.
 */
class BenchmarkIsolationTest {

    private static final Pattern BENCH_REFERENCE =
            Pattern.compile("\\bbench\\.|synthetic_account|seat_event|workload_class|SNIPER_BOT|HOARDER");

    @Test
    void applicationCodeAndMigrationsNeverReferenceTheBenchSchema() throws IOException {
        List<Path> offenders;
        try (Stream<Path> files = Files.walk(Path.of("src", "main"))) {
            offenders = files.filter(Files::isRegularFile)
                    .filter(BenchmarkIsolationTest::referencesBench)
                    .toList();
        }
        assertThat(offenders).isEmpty();
    }

    private static boolean referencesBench(Path file) {
        try {
            return BENCH_REFERENCE.matcher(Files.readString(file)).find();
        } catch (IOException ex) {
            throw new IllegalStateException(ex);
        }
    }
}
