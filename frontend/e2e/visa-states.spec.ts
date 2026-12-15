import { expect, test, type Page } from '@playwright/test';
import {
  USERS,
  createFreshShowtime,
  holdSeatsViaApi,
  joinQueueViaApi,
  myQueueEntry,
  releaseHoldViaApi,
  seatStates,
  waitForAdmission,
} from './support/data.ts';
import { chooseScenario, expectNoCinemaWording, reserveFirstOpenUnit, signInFromHeader, submitLogin } from './support/ui.ts';
import { createVisaSlot, lateBand, opensIn, openingWindow, payViaApi, visaInventory, waitForDraw } from './support/visa.ts';

// Expiry tests rely on the E2E stack's short TTLs (docker-compose.e2e.yml: admission 25s, offer 20s).

function seconds(text: string | null): number {
  const [minutes = 0, rest = 0] = (text ?? '').trim().split(':').map(Number);
  return minutes * 60 + rest;
}

async function stateOf(page: Page) {
  return page.getByTestId('waiting-room');
}

test.describe('FairShot visa waiting-room states', () => {
  test('before registration opens the room counts down to the opening and offers no way to join', async ({ page, request }) => {
    const fixture = await createVisaSlot(request, { category: 'B1-B2', protect: opensIn(10) });

    await page.goto(`/appointments/${fixture.slotId}`);
    const room = await stateOf(page);
    await expect(room).toHaveAttribute('data-state', 'registration_not_open');
    await expect(room.getByRole('heading', { name: 'Registration opens soon' })).toBeVisible();
    await expect(room).toContainText('Arriving early gives no advantage');
    const left = seconds(await page.getByTestId('registration-opens-countdown').textContent());
    expect(left).toBeGreaterThan(9 * 60 - 30);
    expect(left).toBeLessThanOrEqual(10 * 60);
    await expect(page.getByTestId('join-queue')).toHaveCount(0);

    await signInFromHeader(page, USERS.e2eAlice);
    await expect(room).toHaveAttribute('data-state', 'registration_not_open');
    await expect(page.getByTestId('join-queue')).toHaveCount(0);
    await expect(page.getByTestId('reservation-panel')).toHaveCount(0);
    await expect.poll(async () => seconds(await page.getByTestId('registration-opens-countdown').textContent())).toBeLessThan(left);
  });

  test('joining in the registration window waits for the randomized draw, then shows the server rank and position or admission', async ({ page, request }) => {
    test.setTimeout(90_000);
    const fixture = await createVisaSlot(request, { category: 'H-1B', units: 1, protect: openingWindow(15) });
    const slotId = fixture.slotId;

    await page.goto(`/appointments/${slotId}`);
    await signInFromHeader(page, USERS.e2eAlice);
    const room = await stateOf(page);
    await expect(room).toHaveAttribute('data-state', 'registration_open');
    await expect(page.getByTestId('registration-closes-countdown')).toBeVisible();
    await page.getByTestId('join-queue').click();
    await expect(room).toHaveAttribute('data-state', 'waiting_for_draw');
    await expect(page.getByTestId('draw-countdown')).toBeVisible();
    const bob = await joinQueueViaApi(request, USERS.e2eBob, slotId);
    expect(bob.band).toBe('OPENING');

    await waitForDraw(request, slotId);
    // One unit, two entrants: exactly one is admitted; the other waits with its drawn rank.
    let alice = await myQueueEntry(request, USERS.e2eAlice, slotId);
    await expect.poll(async () => {
      alice = await myQueueEntry(request, USERS.e2eAlice, slotId);
      const other = await myQueueEntry(request, USERS.e2eBob, slotId);
      return [alice.status, other.status].sort().join(',');
    }, { timeout: 15_000 }).toBe('ADMITTED,WAITING');
    const ranks = [alice.rank, (await myQueueEntry(request, USERS.e2eBob, slotId)).rank].sort();
    expect(ranks).toEqual([1, 2]);

    if (alice.status === 'ADMITTED') {
      await expect(room).toHaveAttribute('data-state', 'admitted', { timeout: 10_000 });
      await expect(page.getByTestId('admission-countdown')).toBeVisible();
    } else {
      await expect(room).toHaveAttribute('data-state', /^(waiting_for_admission|queue_position_assigned)$/, { timeout: 10_000 });
      await expect(page.getByTestId('queue-position')).toHaveText(String(alice.position));
      await expect(page.getByTestId('queue-rank')).toHaveText(String(alice.rank));
      await expect(page.getByTestId('waiting-room')).toContainText('Draw rank');
    }
  });

  test('an admission that runs out shows the expired state, no rejoin, and a way back to discovery', async ({ page, request }) => {
    test.setTimeout(90_000);
    const fixture = await createVisaSlot(request, { category: 'F-1', protect: lateBand() });

    await page.goto(`/appointments/${fixture.slotId}`);
    await signInFromHeader(page, USERS.e2eBob);
    await page.getByTestId('join-queue').click();
    const room = await stateOf(page);
    await expect(room).toHaveAttribute('data-state', 'admitted', { timeout: 30_000 });
    await expect(page.getByTestId('reservation-panel')).toBeVisible();

    await expect(room).toHaveAttribute('data-state', 'offer_or_admission_expired', { timeout: 45_000 });
    await expect(room.getByRole('heading', { name: 'Your turn expired' })).toBeVisible();
    await expect(page.getByTestId('join-queue')).toHaveCount(0);
    await expect(page.getByTestId('reservation-panel')).toHaveCount(0);
    await expect.poll(async () => (await myQueueEntry(request, USERS.e2eBob, fixture.slotId)).status).toBe('FORFEITED');
    expect((await visaInventory(request, fixture.slotId)).map((unit) => unit.status)).toEqual(['AVAILABLE', 'AVAILABLE']);

    await room.getByRole('link', { name: 'Find another appointment' }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/appointments'
      && url.searchParams.get('category') === String(fixture.slot.category.id)
      && url.searchParams.get('consulate') === String(fixture.slot.consulate.id));
  });

  test('an exclusive offer that is not accepted expires and the interview slot leaves the applicant', async ({ page, request }) => {
    test.setTimeout(120_000);
    const fixture = await createVisaSlot(request, { category: 'B1-B2', units: 1, protect: lateBand() });
    const slotId = fixture.slotId;
    await joinQueueViaApi(request, USERS.e2eAlice, slotId);
    const alice = await waitForAdmission(request, USERS.e2eAlice, slotId);
    const hold = await holdSeatsViaApi(request, USERS.e2eAlice, slotId, [fixture.units[0]!.seatId], alice.admission!.admissionId);

    await page.goto(`/appointments/${slotId}`);
    await signInFromHeader(page, USERS.e2eBob);
    await page.getByTestId('join-queue').click();
    const room = await stateOf(page);
    await expect(room).toHaveAttribute('data-state', /^(waiting_for_admission|queue_position_assigned)$/, { timeout: 15_000 });
    await releaseHoldViaApi(request, USERS.e2eAlice, hold.holdId);
    await expect(room).toHaveAttribute('data-state', 'exclusive_offer', { timeout: 30_000 });
    await expect(page.getByTestId('accept-offer')).toBeVisible();

    await expect(room).toHaveAttribute('data-state', 'offer_or_admission_expired', { timeout: 45_000 });
    await expect(page.getByTestId('accept-offer')).toHaveCount(0);
    await expect(page.getByTestId('join-queue')).toHaveCount(0);
    await expect.poll(async () => (await myQueueEntry(request, USERS.e2eBob, slotId)).status).toBe('FORFEITED');
    // Nobody else is waiting, so the allocator returns the unit to open inventory.
    await expect.poll(async () => (await visaInventory(request, slotId))[0]!.status, { timeout: 15_000 }).toBe('AVAILABLE');
  });

  test('reloading keeps the admitted waiting room and, at checkout, the hold, its countdown and appointment wording', async ({ page, request }) => {
    test.setTimeout(120_000);
    const fixture = await createVisaSlot(request, { category: 'H-1B', protect: lateBand() });

    await page.goto(`/appointments/${fixture.slotId}`);
    await signInFromHeader(page, USERS.e2eBob);
    await page.getByTestId('join-queue').click();
    const room = await stateOf(page);
    await expect(room).toHaveAttribute('data-state', 'admitted', { timeout: 30_000 });
    const admissionLeft = seconds(await page.getByTestId('admission-countdown').textContent());

    await page.reload();
    await signInFromHeader(page, USERS.e2eBob);
    await expect(room).toHaveAttribute('data-state', 'admitted');
    expect(seconds(await page.getByTestId('admission-countdown').textContent())).toBeLessThanOrEqual(admissionLeft);
    const unitName = await reserveFirstOpenUnit(page);
    const checkoutUrl = page.url();
    const heldMs = Number(await page.getByTestId('hold-countdown').getAttribute('data-remaining-ms'));

    await page.reload();
    await page.getByTestId('checkout-sign-in-button').click();
    await submitLogin(page, USERS.e2eBob);
    await expect(page.getByTestId('checkout-page')).toHaveAttribute('data-domain', 'VISA');
    expect(page.url()).toBe(checkoutUrl);
    await expect(page.getByTestId('checkout-title')).toHaveText('Confirm your appointment');
    await expect(page.getByTestId('hold-countdown')).toContainText('Appointment held for');
    await expect(page.getByTestId('checkout-unit')).toContainText(unitName);
    const recoveredMs = Number(await page.getByTestId('hold-countdown').getAttribute('data-remaining-ms'));
    expect(recoveredMs).toBeGreaterThan(0);
    expect(recoveredMs).toBeLessThanOrEqual(heldMs);
    await expectNoCinemaWording(page);

    await chooseScenario(page, 'SUCCESS');
    await page.getByTestId('pay-button').click();
    await expect(page.getByTestId('appointment-confirmed-heading')).toHaveText('Appointment confirmed');
  });

  test('direct navigation in a fresh browser takes checkout, confirmation and history wording from persisted data', async ({ browser, request }) => {
    test.setTimeout(120_000);
    const booked = await createVisaSlot(request, { category: 'F-1', protect: lateBand() });
    await joinQueueViaApi(request, USERS.e2eAlice, booked.slotId);
    let entry = await waitForAdmission(request, USERS.e2eAlice, booked.slotId);
    let hold = await holdSeatsViaApi(request, USERS.e2eAlice, booked.slotId, [booked.units[0]!.seatId], entry.admission!.admissionId);
    const visaBookingId = await payViaApi(request, USERS.e2eAlice, hold.holdId);

    const pending = await createVisaSlot(request, { category: 'B1-B2', protect: lateBand() });
    await joinQueueViaApi(request, USERS.e2eAlice, pending.slotId);
    entry = await waitForAdmission(request, USERS.e2eAlice, pending.slotId);
    hold = await holdSeatsViaApi(request, USERS.e2eAlice, pending.slotId, [pending.units[1]!.seatId], entry.admission!.admissionId);

    const movie = await createFreshShowtime(request, 'Coco');
    const seat = (await seatStates(request, movie.showtimeId)).find((candidate) => candidate.status === 'AVAILABLE')!;
    const movieHold = await holdSeatsViaApi(request, USERS.e2eAlice, movie.showtimeId, [seat.seatId]);
    const movieBookingId = await payViaApi(request, USERS.e2eAlice, movieHold.holdId);

    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      await page.goto(`/checkout/${hold.holdId}`);
      await page.getByTestId('checkout-sign-in-button').click();
      await submitLogin(page, USERS.e2eAlice);
      await expect(page.getByTestId('checkout-page')).toHaveAttribute('data-domain', 'VISA');
      await expect(page.getByTestId('checkout-title')).toHaveText('Confirm your appointment');
      await expect(page.getByTestId('hold-countdown')).toContainText('Appointment held for');
      await expect(page.getByTestId('checkout-unit')).toContainText('Interview slot 2');
      await expectNoCinemaWording(page);

      await page.goto(`/bookings/${visaBookingId}`);
      await page.getByTestId('confirmation-sign-in-button').click();
      await submitLogin(page, USERS.e2eAlice);
      await expect(page.getByTestId('booking-confirmation')).toHaveAttribute('data-domain', 'VISA');
      await expect(page.getByTestId('appointment-confirmed-heading')).toHaveText('Appointment confirmed');
      await expect(page.getByTestId('appointment-unit')).toHaveText('Interview slot 1');
      await expectNoCinemaWording(page);

      await page.goto(`/bookings/${movieBookingId}`);
      await page.getByTestId('confirmation-sign-in-button').click();
      await submitLogin(page, USERS.e2eAlice);
      await expect(page.getByTestId('ticket-movie')).toHaveText(movie.movieTitle);
      await expect(page.getByTestId('booking-confirmation')).not.toHaveAttribute('data-domain', 'VISA');
      await expect(page.getByTestId('appointment-confirmed-heading')).toHaveCount(0);

      await page.goto('/tickets');
      await page.getByTestId('tickets-sign-in').click();
      await submitLogin(page, USERS.e2eAlice);
      const appointment = page.locator(`[data-testid="appointment-card"][data-booking-id="${visaBookingId}"]`);
      await expect(page.getByTestId('ticket-list')).toBeVisible();
      // Parallel specs also book as e2e.alice, so older pages may hold these bookings.
      const ticket = page.locator(`[data-testid="ticket-card"][data-booking-id="${movieBookingId}"]`);
      const loadMore = page.getByTestId('tickets-load-more');
      while (!((await appointment.isVisible()) && (await ticket.isVisible())) && (await loadMore.isVisible())) {
        await loadMore.click();
        await expect(loadMore.or(page.getByText('That is every reservation on your account.'))).not.toHaveAttribute('aria-busy', 'true');
      }
      await expect(appointment.getByTestId('appointment-card-category')).toHaveText(booked.slot.category.name);
      await expect(appointment.getByTestId('appointment-card-when')).toContainText('IST');
      await expect(appointment).toContainText('Interview slot 1');
      await expect(appointment).not.toContainText(/seat|ticket/i);
      await expect(ticket.getByTestId('ticket-card-movie')).toHaveText(movie.movieTitle);
      await expect(ticket.getByTestId('ticket-card-seats')).toHaveText(`${seat.rowLabel}${seat.seatNumber}`);
      await expect(ticket.getByTestId('ticket-card-link')).toHaveText(/View ticket/);
    } finally {
      await context.close();
      await releaseHoldViaApi(request, USERS.e2eAlice, hold.holdId);
    }
  });
});
