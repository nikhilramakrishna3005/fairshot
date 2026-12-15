import { expect, type APIRequestContext } from '@playwright/test';
import { USERS, basicAuth, type DemoUser } from './data.ts';

/**
 * Every visa spec schedules its own appointment slot through the real admin API (as
 * e2e.visa-admin, provisioned by global setup in the E2E database only) and protects it with the
 * registration timing the test needs. Specs never use the seeder's slots, so they neither
 * consume demo inventory nor depend on the calendar day. Start times are random afternoon IST
 * times (the seeder only uses 09:00, 10:30 and 12:00), and a collision with an earlier run's slot
 * on the same screen (409) is retried, so reruns on the same database keep working.
 */

const ZONE = 'Asia/Kolkata';
const FEE = 185;
const MAX_ATTEMPTS = 25;
/** Far-future fixtures: any day in roughly eight years starting 2028. */
const FAR_FIRST_DAY = Date.UTC(2028, 0, 3);
const FAR_DAYS = 2900;
/** Discovery fixtures must be reachable in the calendar within a click or two. */
const SOON_MIN_DAYS = 8;
const SOON_DAYS = 32;

export type VisaCategoryCode = 'F-1' | 'B1-B2' | 'H-1B';

export interface VisaUnit {
  seatId: number;
  label: string;
  status: 'AVAILABLE' | 'HELD' | 'BOOKED' | 'RELEASED' | 'OFFERED';
}

export interface VisaSlot {
  slotId: number;
  consulate: { id: number; name: string };
  category: { id: number; code: string; name: string };
  startsAt: string;
  localStartsAt: string;
  localEndsAt: string;
  capacity: number;
  fee: { amount: number; currency: string };
  protected: boolean;
}

export interface VisaFixture {
  slot: VisaSlot;
  slotId: number;
  /** "yyyy-MM-dd" in IST */
  date: string;
  units: VisaUnit[];
}

export interface ProtectTiming {
  opensAtIso: string;
  openingWindowSeconds: number;
}

/** Window already closed: the draw runs with nobody in it and joiners land in the late band. */
export function lateBand(): ProtectTiming {
  return { opensAtIso: new Date(Date.now() - 60_000).toISOString(), openingWindowSeconds: 5 };
}

/** Window open now for {@code seconds}: joiners enter the randomized draw. */
export function openingWindow(seconds: number): ProtectTiming {
  return { opensAtIso: new Date(Date.now() - 1_000).toISOString(), openingWindowSeconds: seconds };
}

/** Registration opens in {@code minutes}. */
export function opensIn(minutes: number, windowSeconds = 60): ProtectTiming {
  return { opensAtIso: new Date(Date.now() + minutes * 60_000).toISOString(), openingWindowSeconds: windowSeconds };
}

const admin = basicAuth(USERS.visaAdmin);

async function getJson<T>(request: APIRequestContext, url: string, user?: DemoUser): Promise<T> {
  const response = await request.get(url, { headers: user ? basicAuth(user) : {} });
  expect(response.status(), `GET ${url}`).toBe(200);
  return (await response.json()) as T;
}

export function istDate(offsetDays = 0): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(Date.now() + offsetDays * 86_400_000));
}

function randomStart(when: 'far' | 'soon'): string {
  const date = when === 'far'
    ? new Date(FAR_FIRST_DAY + Math.floor(Math.random() * FAR_DAYS) * 86_400_000).toISOString().slice(0, 10)
    : istDate(SOON_MIN_DAYS + Math.floor(Math.random() * SOON_DAYS));
  const hour = 13 + Math.floor(Math.random() * 8);
  const minute = ['00', '15', '30', '45'][Math.floor(Math.random() * 4)];
  return `${date}T${String(hour).padStart(2, '0')}:${minute}:00`;
}

interface AdminTheater {
  theaterId: number;
  name: string;
  screens: Array<{ screenId: number; name: string; seatCount: number }>;
}

async function screenFor(request: APIRequestContext, units: 1 | 2): Promise<{ theaterId: number; screenId: number }> {
  const theaters = (await getJson<AdminTheater[]>(request, '/api/admin/theaters', USERS.visaAdmin))
    .filter((theater) => theater.screens.some((screen) => screen.name === 'Interview Room 1'));
  expect(theaters.length, 'VISA theaters assigned to e2e.visa-admin').toBeGreaterThan(0);
  const theater = theaters[Math.floor(Math.random() * theaters.length)]!;
  if (units === 2) {
    return { theaterId: theater.theaterId, screenId: theater.screens.find((screen) => screen.name === 'Interview Room 1')!.screenId };
  }
  // A one-unit room gives exclusive-offer specs scarcity with only two applicants.
  const response = await request.post(`/api/admin/theaters/${theater.theaterId}/screens`, {
    headers: admin,
    data: {
      name: `E2E Room ${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`,
      rows: [{ rowLabel: 'A', seatCount: 1, category: 'STANDARD' }],
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return { theaterId: theater.theaterId, screenId: ((await response.json()) as { screenId: number }).screenId };
}

/** Schedules (and, unless {@code protect} is null, protects) a fresh visa appointment slot. */
export async function createVisaSlot(
  request: APIRequestContext,
  opts: { category: VisaCategoryCode; units?: 1 | 2; when?: 'far' | 'soon'; protect: ProtectTiming | null },
): Promise<VisaFixture> {
  const categories = await getJson<Array<{ categoryId: number; code: string }>>(request, '/api/visa/categories');
  const category = categories.find((entry) => entry.code === opts.category);
  if (!category) throw new Error(`Visa category ${opts.category} is not seeded on this stack`);
  const { screenId } = await screenFor(request, opts.units ?? 2);

  let showtimeId: number | null = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS && showtimeId === null; attempt++) {
    const response = await request.post('/api/admin/showtimes', {
      headers: admin,
      data: {
        movieId: category.categoryId,
        screenId,
        languageCode: 'en',
        startsAtLocal: randomStart(opts.when ?? 'far'),
        standardPrice: FEE,
        premiumPrice: FEE,
      },
    });
    if (response.status() === 409) continue;
    expect(response.status(), await response.text()).toBe(201);
    showtimeId = ((await response.json()) as { showtimeId: number }).showtimeId;
  }
  if (showtimeId === null) throw new Error(`No free start time on screen ${screenId} after ${MAX_ATTEMPTS} attempts`);

  if (opts.protect) {
    const response = await request.post(`/api/admin/showtimes/${showtimeId}/admission-queue`, {
      headers: admin,
      data: { opensAt: opts.protect.opensAtIso, openingWindowSeconds: opts.protect.openingWindowSeconds },
    });
    expect(response.status(), await response.text()).toBe(201);
  }
  const slot = await getJson<VisaSlot>(request, `/api/visa/slots/${showtimeId}`);
  return { slot, slotId: showtimeId, date: slot.localStartsAt.slice(0, 10), units: await visaInventory(request, showtimeId) };
}

export async function visaInventory(request: APIRequestContext, slotId: number): Promise<VisaUnit[]> {
  return (await getJson<{ units: VisaUnit[] }>(request, `/api/visa/slots/${slotId}/inventory`)).units;
}

export async function waitForDraw(request: APIRequestContext, slotId: number, timeoutMs = 30_000) {
  await expect.poll(async () => (await getJson<{ drawCompleted: boolean }>(request, `/api/showtimes/${slotId}/queue`)).drawCompleted, {
    timeout: timeoutMs,
  }).toBe(true);
}

/** Pays a hold through the API (fresh idempotency key) and returns the booking id. */
export async function payViaApi(request: APIRequestContext, user: DemoUser, holdId: string): Promise<string> {
  const response = await request.post(`/api/holds/${holdId}/payment`, {
    headers: { ...basicAuth(user), 'Idempotency-Key': crypto.randomUUID() },
    data: { scenario: 'SUCCESS' },
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { booking: { bookingId: string } }).booking.bookingId;
}

/** "9:00 AM – 9:45 AM IST", mirroring the app's slot time formatting. */
export function istRange(slot: Pick<VisaSlot, 'localStartsAt' | 'localEndsAt'>): string {
  const clock = (iso: string) => {
    const [hours = 0, minutes = 0] = iso.slice(11, 16).split(':').map(Number);
    return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours >= 12 ? 'PM' : 'AM'}`;
  };
  return `${clock(slot.localStartsAt)} – ${clock(slot.localEndsAt)} IST`;
}
