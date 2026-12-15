#!/usr/bin/env node
// Visa demo driver for the throwaway fairshot-demo stack (scripts/visa-demo.sh). It only calls
// the public and admin HTTP APIs: releases are scheduled and protected exactly as an admin would.
//
//   release [--units 1|2] [--window <seconds>] [--opens-in <seconds>] [--category F-1|B1-B2|H-1B]
//   join <slotId> <username>...
//   status <slotId>
//
// The admin account e2e.visa-admin exists only in throwaway databases (scripts/sql/visa-test-admin.sql).

const BASE = process.env.DEMO_BASE_URL ?? 'http://localhost:3977';
const ADMIN = { username: 'e2e.visa-admin', password: 'dallas-admin-demo' };
/** Public, local-only demo accounts (README). */
const ACCOUNTS = {
  alice: 'alice-demo-pass',
  bob: 'bob-demo-pass',
  'e2e.alice': 'e2e-alice-demo-pass',
  'e2e.bob': 'e2e-bob-demo-pass',
};
const FEE = 185;

if (['3000', '3200'].includes(new URL(BASE).port)) {
  console.error(`Refusing to drive ${BASE}: that is the main or E2E stack, not the demo stack.`);
  process.exit(2);
}

function headers(username, password) {
  return {
    Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
    'X-Requested-With': 'XMLHttpRequest',
    'Content-Type': 'application/json',
  };
}

async function call(path, { method = 'GET', user, body } = {}) {
  const response = await fetch(BASE + path, {
    method,
    headers: user ? headers(user.username, user.password) : { 'X-Requested-With': 'XMLHttpRequest' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function must(path, options, expected = [200]) {
  const result = await call(path, options);
  if (!expected.includes(result.status)) {
    throw new Error(`${options?.method ?? 'GET'} ${path} -> ${result.status} ${JSON.stringify(result.body)}`);
  }
  return result.body;
}

function option(args, name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
}

function istClock(iso) {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(iso));
}

async function release(args) {
  const units = Number(option(args, 'units', '1'));
  const windowSeconds = Number(option(args, 'window', '90'));
  const opensIn = Number(option(args, 'opens-in', '0'));
  const code = option(args, 'category', 'F-1');
  const categories = await must('/api/visa/categories');
  const category = categories.find((entry) => entry.code === code);
  if (!category) throw new Error(`Unknown category ${code}`);

  const theaters = await must('/api/admin/theaters', { user: ADMIN });
  if (theaters.length === 0) throw new Error('e2e.visa-admin has no VISA theaters; run scripts/visa-demo.sh up first');
  const theater = theaters[Math.floor(Math.random() * theaters.length)];
  let screenId = theater.screens.find((screen) => screen.name === 'Interview Room 1')?.screenId;
  if (units === 1) {
    const screen = await must(`/api/admin/theaters/${theater.theaterId}/screens`, {
      method: 'POST',
      user: ADMIN,
      body: { name: `Demo Room ${Date.now().toString(36)}`, rows: [{ rowLabel: 'A', seatCount: 1, category: 'STANDARD' }] },
    }, [201]);
    screenId = screen.screenId;
  }

  let created = null;
  for (let attempt = 0; attempt < 25 && !created; attempt++) {
    // A random afternoon in the next few weeks: never the seeder's 09:00/10:30/12:00 slots.
    const day = new Date(Date.now() + (7 + Math.floor(Math.random() * 21)) * 86_400_000).toISOString().slice(0, 10);
    const startsAtLocal = `${day}T${String(13 + Math.floor(Math.random() * 8)).padStart(2, '0')}:${['00', '15', '30', '45'][attempt % 4]}:00`;
    const result = await call('/api/admin/showtimes', {
      method: 'POST',
      user: ADMIN,
      body: { movieId: category.categoryId, screenId, languageCode: 'en', startsAtLocal, standardPrice: FEE, premiumPrice: FEE },
    });
    if (result.status === 201) created = result.body;
    else if (result.status !== 409) throw new Error(`create showtime -> ${result.status} ${JSON.stringify(result.body)}`);
  }
  if (!created) throw new Error('No free start time found');

  const opensAt = new Date(Date.now() + opensIn * 1000).toISOString();
  const queue = await must(`/api/admin/showtimes/${created.showtimeId}/admission-queue`, {
    method: 'POST',
    user: ADMIN,
    body: { opensAt, openingWindowSeconds: windowSeconds },
  }, [201]);
  const slot = await must(`/api/visa/slots/${created.showtimeId}`);
  console.log(`Release ${slot.slotId}: ${slot.category.name} at ${slot.consulate.name}`);
  console.log(`  Appointment:          ${slot.localStartsAt.slice(0, 16).replace('T', ' ')} IST, ${slot.capacity} interview slot(s)`);
  console.log(`  Registration opens:   ${istClock(queue.opensAt)} IST`);
  console.log(`  Registration closes:  ${istClock(queue.windowClosesAt)} IST (randomized draw right after)`);
  console.log(`  Open in each browser: ${BASE}/appointments/${slot.slotId}`);
}

async function join(args) {
  const [slotId, ...usernames] = args;
  if (!slotId || usernames.length === 0) throw new Error('usage: join <slotId> <username>...');
  for (const username of usernames) {
    const password = ACCOUNTS[username];
    if (!password) throw new Error(`Unknown demo account ${username}`);
    const result = await call(`/api/showtimes/${slotId}/queue`, { method: 'POST', user: { username, password } });
    console.log(`${username}: ${result.status} ${result.body?.status ?? result.body?.code ?? ''} band=${result.body?.band ?? '-'}`);
  }
}

async function status(args) {
  const [slotId] = args;
  if (!slotId) throw new Error('usage: status <slotId>');
  const queue = await must(`/api/showtimes/${slotId}/queue`);
  console.log(`Window ${queue.opensAt} -> ${queue.windowClosesAt}, draw ${queue.drawCompleted ? 'done' : 'pending'}`);
  for (const [username, password] of Object.entries(ACCOUNTS)) {
    const entry = await call(`/api/showtimes/${slotId}/queue/me`, { user: { username, password } });
    if (entry.status === 200) {
      const e = entry.body;
      console.log(`  ${username.padEnd(10)} ${e.status.padEnd(9)} band=${e.band} rank=${e.rank ?? '-'} position=${e.position ?? '-'}`);
    }
  }
  const inventory = await must(`/api/visa/slots/${slotId}/inventory`);
  console.log(`  Units: ${inventory.units.map((unit) => `${unit.label}=${unit.status}`).join(', ')}`);
}

const [command, ...args] = process.argv.slice(2);
const commands = { release, join, status };
if (!commands[command]) {
  console.error('usage: visa-demo.mjs release|join|status ...');
  process.exit(2);
}
commands[command](args).catch((error) => {
  console.error(error.message);
  process.exit(1);
});
