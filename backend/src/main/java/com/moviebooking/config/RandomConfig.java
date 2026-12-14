package com.moviebooking.config;

import java.security.SecureRandom;
import java.util.Random;
import java.util.random.RandomGenerator;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;

/**
 * Single source of randomness for the admission draw, injected like the Clock. Normal operation
 * uses SecureRandom, so the draw is unpredictable. A seed makes draws reproducible and therefore
 * predictable, so it is accepted only with the {@code test} or {@code benchmark} profile.
 */
@Configuration(proxyBeanMethods = false)
public class RandomConfig {

    private static final Logger log = LoggerFactory.getLogger(RandomConfig.class);

    @Bean
    public RandomGenerator admissionRandom(Environment environment, @Value("${fairshot.random.seed:}") String seed) {
        if (seed.isBlank()) {
            return new SecureRandom();
        }
        if (!environment.acceptsProfiles(Profiles.of("test", "benchmark"))) {
            throw new IllegalStateException(
                    "fairshot.random.seed is set without the test or benchmark profile; seeded draws are predictable");
        }
        log.warn("Admission draws use the fixed seed {}; results are reproducible and predictable", seed);
        return new Random(Long.parseLong(seed));
    }
}
