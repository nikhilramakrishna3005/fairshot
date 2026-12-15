package com.moviebooking.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.security.SecureRandom;
import java.util.Random;
import java.util.random.RandomGenerator;

import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

class RandomConfigTest {

    private final RandomConfig config = new RandomConfig();

    @Test
    void withoutASeedTheDrawUsesSecureRandom() {
        assertThat(config.admissionRandom(new MockEnvironment(), "")).isInstanceOf(SecureRandom.class);
    }

    @Test
    void aSeedOutsideTheTestAndBenchmarkProfilesIsRefused() {
        MockEnvironment production = new MockEnvironment();
        production.setActiveProfiles("prod");

        assertThatThrownBy(() -> config.admissionRandom(production, "42")).isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> config.admissionRandom(new MockEnvironment(), "42"))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void aSeedWithTheBenchmarkProfileGivesReproducibleDraws() {
        MockEnvironment benchmark = new MockEnvironment();
        benchmark.setActiveProfiles("benchmark");

        RandomGenerator first = config.admissionRandom(benchmark, "42");
        RandomGenerator second = config.admissionRandom(benchmark, "42");

        assertThat(first).isInstanceOf(Random.class);
        assertThat(first.nextLong()).isEqualTo(second.nextLong());
    }
}
