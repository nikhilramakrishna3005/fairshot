package com.moviebooking.visa;

import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;

import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;

import com.moviebooking.booking.ProtectedSaleService;
import com.moviebooking.theater.TheaterService;

/** The seeder is only constructed when explicitly enabled; even then it must not write to a benchmark database. */
class VisaDemoSeederBenchGuardTest {

    @Test
    void enabledSeederRefusesABenchmarkDatabaseWithoutWriting() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        TheaterService theaters = mock(TheaterService.class);
        ProtectedSaleService protectedSales = mock(ProtectedSaleService.class);
        when(jdbc.queryForObject(anyString(), eq(String.class))).thenReturn("fairshot_bench");

        new VisaDemoSeeder(jdbc, theaters, protectedSales,
                Clock.fixed(Instant.parse("2026-12-15T00:00:00Z"), ZoneOffset.UTC)).run(null);

        verify(jdbc).queryForObject("SELECT current_database()", String.class);
        verifyNoMoreInteractions(jdbc);
        verifyNoInteractions(theaters, protectedSales);
    }
}
