import { expect, type APIRequestContext } from '@playwright/test';

/**
 * Public, local-only demo accounts seeded by Flyway (listed in the README). Never real credentials.
 * Playwright booking tests use e2e.alice / e2e.bob so Alice and Bob's My Tickets stay for manual use.
 */
export const USERS = {
  alice: { username: 'alice', password: 'alice-demo-pass' },
  bob: { username: 'bob', password: 'bob-demo-pass' },
  e2eAlice: { username: 'e2e.alice', password: 'e2e-alice-demo-pass' },
  e2eBob: { username: 'e2e.bob', password: 'e2e-bob-demo-pass' },
  dallasAdmin: { username: 'admin.dallas', password: 'dallas-admin-demo' },
  /** Exists only in the isolated E2E database (e2e/global-setup.ts); same demo password as admin.dallas. */
  visaAdmin: { username: 'e2e.visa-admin', password: 'dallas-admin-demo' },
} as const;

export type DemoUser = (typeof USERS)[keyof typeof USERS];

const THEATER = 'Starlight Cinemas Downtown';
const SCREEN = 'Screen 1';
const DALLAS_CITY_ID = 1;
const SCREEN_LOOKUP_DAYS = 14;
/** Seeded showtimes end on 2027-01-31; test showtimes go after that so they never touch seeded inventory. */
const FIRST_TEST_DAY = Date.UTC(2027, 2, 1);
const TEST_DAYS = 3650;
const MAX_ATTEMPTS = 20;

export interface FreshShowtime {
  showtimeId: number;
  movieId: number;
  movieTitle: string;
  cityId: number;
  theaterId?: number;
  theaterName: string;
  theaterAddress: string;
  localDate: string;
  localStartTime: string;
  standardPrice: number;
  premiumPrice: number;
}

export interface SeatState {
  seatId: number;
  rowLabel: string;
  seatNumber: number;
  status: 'AVAILABLE' | 'HELD' | 'BOOKED' | 'RELEASED' | 'OFFERED';
}

export interface QueueEntryView {
  showtimeId: number;
  status: string;
  band: string;
  rank: number | null;
  position: number | null;
  joinedAt: string;
  drawCompleted: boolean;
  admission: { admissionId: string; expiresAt: string } | null;
}

export interface OfferView {
  showtimeId: number;
  seatId: number;
  expiresAt: string;
  entryStatus: string;
}

export function basicAuth(user: DemoUser): Record<string, string> {
  return {
    Authorization: `Basic ${Buffer.from(`${user.username}:${user.password}`).toString('base64')}`,
    'X-Requested-With': 'XMLHttpRequest',
  };
}

async function json<T>(request: APIRequestContext, url: string, user?: DemoUser): Promise<T> {
  const response = await request.get(url, { headers: user ? basicAuth(user) : {} });
  expect(response.status(), `GET ${url}`).toBe(200);
  return (await response.json()) as T;
}

/** A wall-clock start in the theater's zone, after the seeded schedule so tests never share inventory. */
export function farFutureLocalStart(): { date: string; time: string; startsAtLocal: string } {
  const startsAtLocal = randomSlot();
  return { date: startsAtLocal.slice(0, 10), time: startsAtLocal.slice(11, 16), startsAtLocal };
}

function randomSlot(): string {
  const day = new Date(FIRST_TEST_DAY + Math.floor(Math.random() * TEST_DAYS) * 86_400_000).toISOString().slice(0, 10);
  const hour = 9 + Math.floor(Math.random() * 12);
  const minute = Math.random() < 0.5 ? '00' : '30';
  return `${day}T${String(hour).padStart(2, '0')}:${minute}:00`;
}

/** Screen ids are not exposed directly, so the large Starlight screen is found through the upcoming seeded showtimes. */
async function findScreenId(request: APIRequestContext): Promise<number> {
  for (let day = 0; day < SCREEN_LOOKUP_DAYS; day++) {
    const date = new Date(Date.now() + day * 86_400_000).toISOString().slice(0, 10);
    const search = await json<{ items: Array<{ theaterName: string; screenName: string; screenId: number; cityId: number }> }>(
      request,
      `/api/showtimes?cityId=${DALLAS_CITY_ID}&date=${date}&size=50`,
    );
    // Unknown query parameters are ignored by the API, so prove the city filter was applied.
    expect(search.items.map((item) => item.cityId).filter((cityId) => cityId !== DALLAS_CITY_ID), `cityId filter on ${date}`)
      .toEqual([]);
    const match = search.items.find((item) => item.theaterName === THEATER && item.screenName === SCREEN);
    if (match) return match.screenId;
  }
  throw new Error(`No showtime for ${THEATER} ${SCREEN} in the next ${SCREEN_LOOKUP_DAYS} days`);
}

/**
 * Schedules a brand-new showtime of a seeded movie through the theater-admin API, so every test
 * gets its own untouched seat inventory: no database reset, no shared seats, no test ordering.
 * A random far-future slot that collides with an earlier run's showtime is retried.
 */
export async function createFreshShowtime(request: APIRequestContext, movieTitle: string): Promise<FreshShowtime> {
  const movies = await json<Array<{ id: number; title: string }>>(request, '/api/movies');
  const movie = movies.find((candidate) => candidate.title === movieTitle);
  if (!movie) throw new Error(`Seeded movie "${movieTitle}" not found`);

  const screenId = await findScreenId(request);

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const response = await request.post('/api/admin/showtimes', {
      headers: basicAuth(USERS.dallasAdmin),
      data: {
        movieId: movie.id,
        screenId,
        languageCode: 'en',
        startsAtLocal: randomSlot(),
        standardPrice: 12.5,
        premiumPrice: 16,
      },
    });
    if (response.status() === 409) continue;
    expect(response.status(), await response.text()).toBe(201);
    const created = (await response.json()) as { showtimeId: number };
    const detail = await json<{
      localDate: string;
      localStartTime: string;
      theater: { id: number; name: string; address: string; city: { id: number } };
      prices: Array<{ category: string; price: number }>;
    }>(request, `/api/showtimes/${created.showtimeId}`);
    const priceOf = (category: string) => detail.prices.find((entry) => entry.category === category)?.price ?? NaN;
    return {
      showtimeId: created.showtimeId,
      movieId: movie.id,
      movieTitle: movie.title,
      cityId: detail.theater.city.id,
      theaterId: detail.theater.id,
      theaterName: detail.theater.name,
      theaterAddress: detail.theater.address,
      localDate: detail.localDate,
      localStartTime: detail.localStartTime,
      standardPrice: priceOf('STANDARD'),
      premiumPrice: priceOf('PREMIUM'),
    };
  }
  throw new Error(`No free slot found on ${THEATER} ${SCREEN} after ${MAX_ATTEMPTS} attempts`);
}

export async function seatStates(request: APIRequestContext, showtimeId: number): Promise<SeatState[]> {
  const map = await json<{ seats: SeatState[] }>(request, `/api/showtimes/${showtimeId}/seats`);
  return map.seats;
}

export function seatName(seat: Pick<SeatState, 'rowLabel' | 'seatNumber'>): string {
  return `${seat.rowLabel}${seat.seatNumber}`;
}

export async function holdSeatsViaApi(
  request: APIRequestContext,
  user: DemoUser,
  showtimeId: number,
  seatIds: number[],
  admissionId?: string,
) {
  const response = await request.post(`/api/showtimes/${showtimeId}/holds`, {
    headers: basicAuth(user),
    data: admissionId !== undefined ? { seatIds, admissionId } : { seatIds },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as { holdId: string };
}

export async function releaseHoldViaApi(request: APIRequestContext, user: DemoUser, holdId: string) {
  const response = await request.delete(`/api/holds/${holdId}`, { headers: basicAuth(user) });
  expect(response.status(), await response.text()).toBe(204);
}

export async function bookingFor(request: APIRequestContext, user: DemoUser, bookingId: string) {
  return json<{ bookingId: string; reference: string; status: string; seats: Array<{ rowLabel: string; seatNumber: number }>; totalAmount: number }>(
    request,
    `/api/bookings/${bookingId}`,
    user,
  );
}

/** Marks a showtime as a Fair sale (admin-only). Prefer a past opensAt and a short window so the draw can run quickly. */
export async function protectShowtime(
  request: APIRequestContext,
  showtimeId: number,
  opts: { opensAtIso: string; openingWindowSeconds: number },
) {
  const response = await request.post(`/api/admin/showtimes/${showtimeId}/admission-queue`, {
    headers: basicAuth(USERS.dallasAdmin),
    data: { opensAt: opts.opensAtIso, openingWindowSeconds: opts.openingWindowSeconds },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as {
    showtimeId: number;
    opensAt: string;
    windowClosesAt: string;
    drawCompleted: boolean;
  };
}

/** Past opensAt + short window so the allocator can draw and admit within a few seconds of join. */
export function quickProtectOptions(windowSeconds = 8): { opensAtIso: string; openingWindowSeconds: number } {
  const opensAt = new Date(Date.now() - (windowSeconds + 5) * 1000);
  return { opensAtIso: opensAt.toISOString(), openingWindowSeconds: windowSeconds };
}

export async function joinQueueViaApi(request: APIRequestContext, user: DemoUser, showtimeId: number) {
  const response = await request.post(`/api/showtimes/${showtimeId}/queue`, { headers: basicAuth(user) });
  expect([200, 201], await response.text()).toContain(response.status());
  return (await response.json()) as QueueEntryView;
}

export async function myQueueEntry(request: APIRequestContext, user: DemoUser, showtimeId: number) {
  const response = await request.get(`/api/showtimes/${showtimeId}/queue/me`, { headers: basicAuth(user) });
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as QueueEntryView;
}

/** Polls until the customer is ADMITTED with a live admission (allocator runs about every 1s in Docker). */
export async function waitForAdmission(
  request: APIRequestContext,
  user: DemoUser,
  showtimeId: number,
  timeoutMs = 30_000,
): Promise<QueueEntryView> {
  const deadline = Date.now() + timeoutMs;
  let last: QueueEntryView | null = null;
  while (Date.now() < deadline) {
    const response = await request.get(`/api/showtimes/${showtimeId}/queue/me`, { headers: basicAuth(user) });
    if (response.status() === 200) {
      last = (await response.json()) as QueueEntryView;
      if (last.status === 'ADMITTED' && last.admission?.admissionId) {
        return last;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(
    `Timed out waiting for ADMITTED on showtime ${showtimeId} for ${user.username}; last=${JSON.stringify(last)}`,
  );
}

/** Polls GET /offer until the customer has a live exclusive offer. */
export async function waitForOffer(
  request: APIRequestContext,
  user: DemoUser,
  showtimeId: number,
  timeoutMs = 30_000,
): Promise<OfferView> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await request.get(`/api/showtimes/${showtimeId}/offer`, { headers: basicAuth(user) });
    if (response.status() === 200) {
      return (await response.json()) as OfferView;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(`Timed out waiting for exclusive offer on showtime ${showtimeId} for ${user.username}`);
}

/**
 * Creates a brand-new one-seat screen and schedules a showtime on it. Scarce inventory keeps a
 * second queue entrant WAITING so released seats become exclusive offers instead of reopening FCFS.
 */
export async function createOneSeatShowtime(request: APIRequestContext, movieTitle: string): Promise<FreshShowtime> {
  const movies = await json<Array<{ id: number; title: string }>>(request, '/api/movies');
  const movie = movies.find((candidate) => candidate.title === movieTitle);
  if (!movie) throw new Error(`Seeded movie "${movieTitle}" not found`);

  const theaters = await json<Array<{ theaterId: number; name: string }>>(request, '/api/admin/theaters', USERS.dallasAdmin);
  const theater = theaters.find((entry) => entry.name === THEATER);
  if (!theater) throw new Error(`Theater ${THEATER} not assigned to dallas admin`);

  const screenName = `E2E Fair ${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
  const screenResponse = await request.post(`/api/admin/theaters/${theater.theaterId}/screens`, {
    headers: basicAuth(USERS.dallasAdmin),
    data: { name: screenName, rows: [{ rowLabel: 'A', seatCount: 1, category: 'STANDARD' }] },
  });
  expect(screenResponse.status(), await screenResponse.text()).toBe(201);
  const screen = (await screenResponse.json()) as { screenId: number };

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const response = await request.post('/api/admin/showtimes', {
      headers: basicAuth(USERS.dallasAdmin),
      data: {
        movieId: movie.id,
        screenId: screen.screenId,
        languageCode: 'en',
        startsAtLocal: randomSlot(),
        standardPrice: 12.5,
        premiumPrice: 16,
      },
    });
    if (response.status() === 409) continue;
    expect(response.status(), await response.text()).toBe(201);
    const created = (await response.json()) as { showtimeId: number };
    const detail = await json<{
      localDate: string;
      localStartTime: string;
      theater: { id: number; name: string; address: string; city: { id: number } };
      prices: Array<{ category: string; price: number }>;
    }>(request, `/api/showtimes/${created.showtimeId}`);
    const priceOf = (category: string) => detail.prices.find((entry) => entry.category === category)?.price ?? NaN;
    return {
      showtimeId: created.showtimeId,
      movieId: movie.id,
      movieTitle: movie.title,
      cityId: detail.theater.city.id,
      theaterId: detail.theater.id,
      theaterName: detail.theater.name,
      theaterAddress: detail.theater.address,
      localDate: detail.localDate,
      localStartTime: detail.localStartTime,
      standardPrice: priceOf('STANDARD'),
      premiumPrice: priceOf('PREMIUM'),
    };
  }
  throw new Error(`No free slot found on one-seat screen after ${MAX_ATTEMPTS} attempts`);
}
