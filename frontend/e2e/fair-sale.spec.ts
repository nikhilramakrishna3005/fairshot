import { expect, test } from '@playwright/test';
import {
  USERS,
  basicAuth,
  bookingFor,
  createFreshShowtime,
  createOneSeatShowtime,
  holdSeatsViaApi,
  joinQueueViaApi,
  myQueueEntry,
  protectShowtime,
  quickProtectOptions,
  releaseHoldViaApi,
  seatName,
  seatStates,
  waitForAdmission,
  waitForOffer,
} from './support/data.ts';
import {
  chooseScenario,
  openShowtimeFromDiscovery,
  seat,
  selectSeats,
  submitLogin,
  usd,
} from './support/ui.ts';

const BOOKING_REFERENCE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;

test.describe('FairShot protected sales', () => {
  test('a customer joins the waiting room, is admitted, and books one seat', async ({ page, request }) => {
    test.setTimeout(90_000);
    const showtime = await createFreshShowtime(request, 'Inception');
    await protectShowtime(request, showtime.showtimeId, quickProtectOptions(8));
    const expectedTotal = usd(showtime.standardPrice);

    await openShowtimeFromDiscovery(page, showtime);
    await page.getByTestId('nav-login-button').click();
    await submitLogin(page, USERS.e2eAlice);

    const waitingRoom = page.getByTestId('waiting-room');
    await expect(waitingRoom).toBeVisible();
    await expect(waitingRoom).toHaveAttribute('data-state', 'registration_open');
    await expect(page.getByTestId('continue-button')).toBeDisabled();

    await page.getByTestId('join-queue').click();
    await expect(waitingRoom).not.toHaveAttribute('data-state', 'registration_open');

    await expect(waitingRoom).toHaveAttribute('data-state', 'admitted', { timeout: 30_000 });
    await expect(page.getByTestId('admission-countdown')).toBeVisible();

    await selectSeats(page, ['C5']);
    await expect(page.getByTestId('total-price')).toHaveText(expectedTotal);
    await page.getByTestId('continue-button').click();
    await expect(page.getByTestId('checkout-page')).toBeVisible();

    await chooseScenario(page, 'SUCCESS');
    await page.getByTestId('pay-button').click();
    await expect(page.getByTestId('booking-confirmation')).toBeVisible();
    await expect(page.getByTestId('booking-reference')).toHaveText(BOOKING_REFERENCE);
    await expect(page.getByTestId('ticket-seats')).toHaveText('C5');
    await expect(page.getByTestId('ticket-total')).toHaveText(expectedTotal);

    const bookingId = await page.getByTestId('booking-confirmation').getAttribute('data-booking-id');
    const booking = await bookingFor(request, USERS.e2eAlice, bookingId!);
    expect(booking.status).toBe('CONFIRMED');
    expect((await seatStates(request, showtime.showtimeId)).find((s) => seatName(s) === 'C5')?.status).toBe('BOOKED');
  });

  test('a released seat becomes an exclusive offer that the next customer can accept and book', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const showtime = await createOneSeatShowtime(request, 'Spirited Away');
    await protectShowtime(request, showtime.showtimeId, quickProtectOptions(8));

    await joinQueueViaApi(request, USERS.e2eAlice, showtime.showtimeId);
    await joinQueueViaApi(request, USERS.e2eBob, showtime.showtimeId);

    const alice = await waitForAdmission(request, USERS.e2eAlice, showtime.showtimeId);
    // One AVAILABLE seat → only Alice is admitted; Bob stays WAITING for the reallocation offer.
    await expect.poll(async () => (await myQueueEntry(request, USERS.e2eBob, showtime.showtimeId)).status, {
      timeout: 15_000,
    }).toBe('WAITING');

    const onlySeat = (await seatStates(request, showtime.showtimeId)).find((s) => s.status === 'AVAILABLE')!;
    const { holdId } = await holdSeatsViaApi(
      request,
      USERS.e2eAlice,
      showtime.showtimeId,
      [onlySeat.seatId],
      alice.admission!.admissionId,
    );
    await releaseHoldViaApi(request, USERS.e2eAlice, holdId);

    await expect.poll(async () => {
      const states = await seatStates(request, showtime.showtimeId);
      return states.find((s) => s.seatId === onlySeat.seatId)?.status;
    }).toMatch(/RELEASED|OFFERED/);

    const offer = await waitForOffer(request, USERS.e2eBob, showtime.showtimeId);
    expect(offer.seatId).toBe(onlySeat.seatId);

    await page.goto(`/showtimes/${showtime.showtimeId}/seats`);
    await page.getByTestId('nav-login-button').click();
    await submitLogin(page, USERS.e2eBob);

    const waitingRoom = page.getByTestId('waiting-room');
    await expect(waitingRoom).toHaveAttribute('data-state', 'exclusive_offer', { timeout: 15_000 });
    await expect(page.getByTestId('accept-offer')).toBeVisible();
    await page.getByTestId('accept-offer').click();

    await expect(page.getByTestId('checkout-page')).toBeVisible();
    await chooseScenario(page, 'SUCCESS');
    await page.getByTestId('pay-button').click();
    await expect(page.getByTestId('booking-confirmation')).toBeVisible();
    await expect(page.getByTestId('ticket-seats')).toHaveText(seatName(onlySeat));
    const bookingId = await page.getByTestId('booking-confirmation').getAttribute('data-booking-id');
    expect((await bookingFor(request, USERS.e2eBob, bookingId!)).status).toBe('CONFIRMED');
  });

  test('without admission seats stay locked, and RELEASED or OFFERED seats cannot be held from the map', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const showtime = await createOneSeatShowtime(request, 'Coco');
    await protectShowtime(request, showtime.showtimeId, quickProtectOptions(8));

    await openShowtimeFromDiscovery(page, showtime);
    await page.getByTestId('nav-login-button').click();
    await submitLogin(page, USERS.e2eBob);
    await expect(page.getByTestId('waiting-room')).toHaveAttribute('data-state', 'registration_open');
    await expect(page.getByTestId('continue-button')).toBeDisabled();
    const only = seat(page, 'A1');
    await expect(only).toHaveAttribute('data-status', 'AVAILABLE');
    await expect(only).toHaveAttribute('aria-disabled', 'true');
    // Map is aria-disabled until admission; force the click to prove selection stays empty.
    await only.click({ force: true });
    await expect(only).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('selected-seat-summary')).toContainText('Waiting room admission unlocks');

    const denied = await request.post(`/api/showtimes/${showtime.showtimeId}/holds`, {
      headers: basicAuth(USERS.e2eBob),
      data: { seatIds: [(await seatStates(request, showtime.showtimeId))[0]!.seatId] },
    });
    expect([403, 409]).toContain(denied.status());
    const deniedBody = (await denied.json()) as { code?: string };
    expect(deniedBody.code).toMatch(/ADMISSION_REQUIRED|ADMISSION_/);

    await joinQueueViaApi(request, USERS.e2eAlice, showtime.showtimeId);
    await joinQueueViaApi(request, USERS.e2eBob, showtime.showtimeId);
    const alice = await waitForAdmission(request, USERS.e2eAlice, showtime.showtimeId);
    const available = (await seatStates(request, showtime.showtimeId)).find((s) => s.status === 'AVAILABLE')!;
    const { holdId } = await holdSeatsViaApi(
      request,
      USERS.e2eAlice,
      showtime.showtimeId,
      [available.seatId],
      alice.admission!.admissionId,
    );
    await releaseHoldViaApi(request, USERS.e2eAlice, holdId);
    await waitForOffer(request, USERS.e2eBob, showtime.showtimeId);

    // Credentials are memory-only; reload signs the browser out.
    await page.reload();
    await page.getByTestId('nav-login-button').click();
    await submitLogin(page, USERS.e2eBob);
    await expect(page.getByTestId('waiting-room')).toHaveAttribute('data-state', 'exclusive_offer', { timeout: 15_000 });
    const offered = seat(page, seatName(available));
    await expect(offered).toHaveAttribute('data-status', 'OFFERED');
    await expect(offered).toHaveAttribute('aria-disabled', 'true');
    await offered.click({ force: true });
    await expect(offered).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('continue-button')).toHaveCount(0);

    // Sniper path: Alice already consumed her admission; a direct hold on the offered seat must fail.
    const sniper = await request.post(`/api/showtimes/${showtime.showtimeId}/holds`, {
      headers: basicAuth(USERS.e2eAlice),
      data: { seatIds: [available.seatId], admissionId: alice.admission!.admissionId },
    });
    expect([403, 409]).toContain(sniper.status());
  });

  test('registration_not_open, entitlement_consumed, and expired admission are shown in the waiting room', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);

    const future = await createFreshShowtime(request, 'Parasite');
    const opensAt = new Date(Date.now() + 10 * 60_000).toISOString();
    await protectShowtime(request, future.showtimeId, { opensAtIso: opensAt, openingWindowSeconds: 60 });

    await openShowtimeFromDiscovery(page, future);
    await page.getByTestId('nav-login-button').click();
    await submitLogin(page, USERS.e2eAlice);
    await expect(page.getByTestId('waiting-room')).toHaveAttribute('data-state', 'registration_not_open');
    await expect(page.getByTestId('continue-button')).toBeDisabled();
    await expect(page.getByTestId('join-queue')).toHaveCount(0);

    const live = await createFreshShowtime(request, 'Parasite');
    await protectShowtime(request, live.showtimeId, quickProtectOptions(8));
    await joinQueueViaApi(request, USERS.e2eAlice, live.showtimeId);
    const admission = await waitForAdmission(request, USERS.e2eAlice, live.showtimeId);
    const seatToHold = (await seatStates(request, live.showtimeId)).find((s) => s.status === 'AVAILABLE')!;
    await holdSeatsViaApi(
      request,
      USERS.e2eAlice,
      live.showtimeId,
      [seatToHold.seatId],
      admission.admission!.admissionId,
    );

    await page.goto(`/showtimes/${live.showtimeId}/seats`);
    // Credentials live only in memory — sign in again after navigation from the other showtime.
    if (await page.getByTestId('nav-login-button').isVisible()) {
      await page.getByTestId('nav-login-button').click();
      await submitLogin(page, USERS.e2eAlice);
    }
    await expect(page.getByTestId('waiting-room')).toHaveAttribute('data-state', 'entitlement_consumed', {
      timeout: 15_000,
    });

    const expireShow = await createOneSeatShowtime(request, 'Parasite');
    await protectShowtime(request, expireShow.showtimeId, quickProtectOptions(8));
    await joinQueueViaApi(request, USERS.e2eBob, expireShow.showtimeId);
    await waitForAdmission(request, USERS.e2eBob, expireShow.showtimeId);

    await page.goto(`/showtimes/${expireShow.showtimeId}/seats`);
    if (await page.getByTestId('nav-login-button').isVisible()) {
      await page.getByTestId('nav-login-button').click();
      await submitLogin(page, USERS.e2eBob);
    } else {
      await page.getByTestId('nav-logout-button').click();
      await page.getByTestId('nav-login-button').click();
      await submitLogin(page, USERS.e2eBob);
    }
    await expect(page.getByTestId('waiting-room')).toHaveAttribute('data-state', 'admitted', { timeout: 15_000 });

    // Requires the e2e Compose override (admission TTL 25s). Default stack keeps 120s.
    //   docker compose -f docker-compose.yml -f docker-compose.e2e.yml up --build -d --wait
    await expect(page.getByTestId('waiting-room')).toHaveAttribute('data-state', 'offer_or_admission_expired', {
      timeout: 45_000,
    });
    await expect.poll(async () => (await myQueueEntry(request, USERS.e2eBob, expireShow.showtimeId)).status, {
      timeout: 10_000,
    }).toBe('FORFEITED');
  });
});
