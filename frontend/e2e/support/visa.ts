import { expect, type APIRequestContext } from '@playwright/test';
import { basicAuth, type DemoUser } from './data.ts';

/**
 * Visa specs run against the slots the guarded demo seeder creates on the main stack (5 consulates
 * x next 5 IST weekdays x 3 times, two interview slots each, protected with a short registration
 * window that has closed by test time, so joiners land in the late band and are admitted in
 * arrival order). Specs pick a slot that still has open units and that none of their accounts
 * has joined before, because a queue entry cannot be repeated in the same release. Every run
 * books units and uses up entries, so after roughly 25 runs per category the seeded week runs
 * out: restarting the backend seeds newly reached weekdays (or use a fresh stack).
 */

const ZONE = 'Asia/Kolkata';
const DAYS_AHEAD = 10;

export interface VisaCategory {
  categoryId: number;
  code: string;
  name: string;
}

export interface VisaConsulate {
  consulateId: number;
  name: string;
  city: string;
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

export interface VisaUnit {
  seatId: number;
  label: string;
  status: 'AVAILABLE' | 'HELD' | 'BOOKED' | 'RELEASED' | 'OFFERED';
}

export interface FoundSlot {
  slot: VisaSlot;
  consulate: VisaConsulate;
  category: VisaCategory;
  /** "yyyy-MM-dd" in IST */
  date: string;
  units: VisaUnit[];
}

async function getJson<T>(request: APIRequestContext, url: string): Promise<T> {
  const response = await request.get(url);
  expect(response.status(), `GET ${url}`).toBe(200);
  return (await response.json()) as T;
}

export function istDate(offsetDays = 0): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(Date.now() + offsetDays * 86_400_000));
}

export async function visaInventory(request: APIRequestContext, slotId: number): Promise<VisaUnit[]> {
  return (await getJson<{ units: VisaUnit[] }>(request, `/api/visa/slots/${slotId}/inventory`)).units;
}

async function hasJoined(request: APIRequestContext, user: DemoUser, slotId: number): Promise<boolean> {
  const response = await request.get(`/api/showtimes/${slotId}/queue/me`, { headers: basicAuth(user) });
  expect([200, 404], `queue/me for ${user.username}`).toContain(response.status());
  return response.status() === 200;
}

/**
 * The first seeded slot of a category whose registration window has closed (late band), with at
 * least {@code minAvailable} open units, that none of {@code users} has joined.
 */
export async function findOpenVisaSlot(
  request: APIRequestContext,
  opts: { categoryCode: string; users: DemoUser[]; minAvailable: number },
): Promise<FoundSlot> {
  const categories = await getJson<VisaCategory[]>(request, '/api/visa/categories');
  const consulates = await getJson<VisaConsulate[]>(request, '/api/visa/consulates');
  const category = categories.find((entry) => entry.code === opts.categoryCode);
  if (!category) throw new Error(`Visa category ${opts.categoryCode} is not seeded (is FAIRSHOT_VISA_DEMO_SEED enabled?)`);

  for (let day = 0; day < DAYS_AHEAD; day++) {
    const date = istDate(day);
    for (const consulate of consulates) {
      const slots = await getJson<VisaSlot[]>(
        request,
        `/api/visa/slots?consulateId=${consulate.consulateId}&categoryId=${category.categoryId}&date=${date}`,
      );
      for (const slot of slots) {
        if (!slot.protected) continue;
        const queue = await getJson<{ windowClosesAt: string; drawCompleted: boolean }>(request, `/api/showtimes/${slot.slotId}/queue`);
        if (!queue.drawCompleted || Date.parse(queue.windowClosesAt) > Date.now()) continue;
        const units = await visaInventory(request, slot.slotId);
        if (units.filter((unit) => unit.status === 'AVAILABLE').length < opts.minAvailable) continue;
        let joined = false;
        for (const user of opts.users) {
          if (await hasJoined(request, user, slot.slotId)) {
            joined = true;
            break;
          }
        }
        if (!joined) return { slot, consulate, category, date, units };
      }
    }
  }
  throw new Error(
    `No seeded ${opts.categoryCode} slot with ${opts.minAvailable} open unit(s) that ${opts.users.map((u) => u.username).join(', ')} ` +
      'have not joined. The demo week is used up: restart the backend to seed new weekdays, or use a fresh stack.',
  );
}

/** "9:00 AM – 9:45 AM IST", mirroring the app's slot time formatting. */
export function istRange(slot: Pick<VisaSlot, 'localStartsAt' | 'localEndsAt'>): string {
  const clock = (iso: string) => {
    const [hours = 0, minutes = 0] = iso.slice(11, 16).split(':').map(Number);
    return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours >= 12 ? 'PM' : 'AM'}`;
  };
  return `${clock(slot.localStartsAt)} – ${clock(slot.localEndsAt)} IST`;
}
