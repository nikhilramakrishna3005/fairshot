import { expect, test, type Page, type Request } from '@playwright/test';
import {
  USERS,
  basicAuth,
  holdSeatsViaApi,
  joinQueueViaApi,
  myQueueEntry,
  releaseHoldViaApi,
  waitForAdmission,
} from './support/data.ts';
import { chooseScenario, longDate, submitLogin, usd } from './support/ui.ts';
import { findOpenVisaSlot, istDate, istRange, visaInventory } from './support/visa.ts';

// Each test uses its own visa category so parallel workers never share a slot or a queue.
// See support/visa.ts for how slots are chosen and when the seeded inventory runs out.

const BOOKING_REFERENCE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;
const DISCLAIMER = /not affiliated with the U\.S\. Department of State/;

async function expectNoCinemaWording(page: Page) {
  const text = await page.locator('main').innerText();
  expect(text).not.toMatch(/\b(seats?|tickets?|showtimes?|screen|movie|admit \d)\b/i);
}

async function reserveFirstOpenUnit(page: Page): Promise<string> {
  const unit = page.locator('[data-testid="appointment-unit"][data-status="AVAILABLE"]').first();
  await expect(unit).toBeVisible();
  const name = (await unit.locator('span.block').first().textContent())!;
  await unit.click();
  await expect(page.getByTestId('reserve-appointment')).toHaveText(new RegExp(`^Reserve ${name} · \\$185\\.00$`));
  await page.getByTestId('reserve-appointment').click();
  return name;
}

test.describe('FairShot visa appointments', () => {
  test('landing to discovery to waiting room, admitted, reserved, paid, and confirmed with appointment wording that survives a reload', async ({ page, request }) => {
    test.setTimeout(120_000);
    const found = await findOpenVisaSlot(request, { categoryCode: 'F-1', users: [USERS.e2eAlice], minAvailable: 1 });

    await page.goto('/');
    await expect(page.getByTestId('landing-headline')).toHaveText('Fair access. Not fastest access.');
    await expect(page.getByTestId('illustration-label')).toContainText('Illustration');
    await expect(page.getByTestId('visa-disclaimer')).toContainText(DISCLAIMER);
    await page.getByTestId('landing-find-appointments').click();

    await expect(page).toHaveURL(/\/appointments$/);
    await page.getByTestId('category-option-F-1').click();
    await page.getByTestId(`consulate-option-${found.consulate.consulateId}`).click();
    if (found.date.slice(0, 7) > istDate(0).slice(0, 7)) {
      await page.getByTestId('calendar-next').click();
    }
    const day = page.getByTestId(`calendar-day-${found.date}`);
    await expect(day).toHaveAttribute('data-has-slots', 'true');
    await day.click();
    await expect(page.getByTestId('selected-date')).toHaveText(longDate(found.date));
    const card = page.locator(`[data-testid="slot-card"][data-slot-id="${found.slot.slotId}"]`);
    await expect(card.getByTestId('slot-time')).toHaveText(istRange(found.slot));
    await expect(card.getByTestId('slot-protected')).toBeVisible();
    await expect(card.getByTestId('slot-availability')).toHaveText(/^\d of 2 open$/);
    await card.getByTestId(`slot-open-${found.slot.slotId}`).click();

    await expect(page).toHaveURL(new RegExp(`/appointments/${found.slot.slotId}$`));
    const room = page.getByTestId('waiting-room');
    await expect(room).toHaveAttribute('data-state', 'registration_open');
    await expect(page.getByTestId('sign-in-required')).toBeVisible();
    await expect(page.getByTestId('visa-backend-disclaimer')).toContainText('independent simulation');
    await page.getByTestId('join-queue').click();
    await submitLogin(page, USERS.e2eAlice);

    await expect(room).toHaveAttribute('data-state', 'admitted', { timeout: 30_000 });
    await expect(page.getByTestId('admission-countdown')).toBeVisible();
    await expect(page.getByTestId('reservation-panel')).toBeVisible();
    await expectNoCinemaWording(page);
    const unitName = await reserveFirstOpenUnit(page);

    const checkout = page.getByTestId('checkout-page');
    await expect(checkout).toHaveAttribute('data-domain', 'VISA');
    await expect(page.getByTestId('checkout-title')).toHaveText('Confirm your appointment');
    await expect(page.getByTestId('hold-countdown')).toContainText('Appointment held for');
    await expect(page.getByTestId('visa-payment-notice')).toContainText('not an official visa fee');
    await expect(page.getByTestId('checkout-unit')).toContainText(unitName);
    await expectNoCinemaWording(page);
    await chooseScenario(page, 'SUCCESS');
    await page.getByTestId('pay-button').click();

    await expect(page).toHaveURL(/\/bookings\/[0-9a-f-]{36}$/);
    const confirmation = page.getByTestId('booking-confirmation');
    await expect(confirmation).toHaveAttribute('data-domain', 'VISA');
    await expect(page.getByTestId('appointment-confirmed-heading')).toHaveText('Appointment confirmed');
    await expect(page.getByTestId('booking-reference')).toHaveText(BOOKING_REFERENCE);
    await expect(page.getByTestId('appointment-unit')).toHaveText(unitName);
    await expect(page.getByTestId('appointment-time')).toHaveText(istRange(found.slot));
    await expect(page.getByTestId('appointment-consulate')).toContainText(found.consulate.name);
    await expect(page.getByTestId('ticket-total')).toHaveText(usd(185));
    await expect(page.getByTestId('visa-disclaimer')).toContainText(DISCLAIMER);
    await expect(page.getByTestId('visa-backend-disclaimer')).toBeVisible();
    await expectNoCinemaWording(page);
    const bookingId = (await confirmation.getAttribute('data-booking-id'))!;
    const reference = (await page.getByTestId('booking-reference').textContent())!;

    const booking = await request.get(`/api/bookings/${bookingId}`, { headers: basicAuth(USERS.e2eAlice) });
    expect(booking.status()).toBe(200);
    expect(await booking.json()).toMatchObject({ status: 'CONFIRMED', reservationDomain: 'VISA', showtimeId: found.slot.slotId });

    // A reload drops the in-memory session; the wording comes back from the persisted booking.
    await page.reload();
    await page.getByTestId('confirmation-sign-in-button').click();
    await submitLogin(page, USERS.e2eAlice);
    await expect(page.getByTestId('appointment-confirmed-heading')).toHaveText('Appointment confirmed');
    await expect(page.getByTestId('booking-reference')).toHaveText(reference);
    await expect(page.getByTestId('visa-disclaimer')).toContainText(DISCLAIMER);
    await expectNoCinemaWording(page);

    await page.getByTestId('confirmation-my-tickets').click();
    const historyCard = page.locator(`[data-testid="appointment-card"][data-booking-id="${bookingId}"]`);
    await expect(historyCard.getByTestId('appointment-card-reference')).toHaveText(reference);
    await expect(historyCard.getByTestId('appointment-card-when')).toContainText('IST');
  });

  test('a declined appointment payment books nothing and a retry books exactly once', async ({ page, request }) => {
    test.setTimeout(120_000);
    const found = await findOpenVisaSlot(request, { categoryCode: 'B1-B2', users: [USERS.e2eBob], minAvailable: 1 });
    const bookedBefore = found.units.filter((unit) => unit.status === 'BOOKED').length;
    const payments: Array<{ key: string | null; request: Request }> = [];
    page.on('request', (sent) => {
      if (sent.method() === 'POST' && /\/api\/holds\/[^/]+\/payment$/.test(sent.url())) {
        payments.push({ key: sent.headers()['idempotency-key'] ?? null, request: sent });
      }
    });

    await page.goto(`/appointments/${found.slot.slotId}`);
    await page.getByTestId('nav-login-button').click();
    await submitLogin(page, USERS.e2eBob);
    await page.getByTestId('join-queue').click();
    await expect(page.getByTestId('waiting-room')).toHaveAttribute('data-state', 'admitted', { timeout: 30_000 });
    const unitName = await reserveFirstOpenUnit(page);
    await expect(page.getByTestId('checkout-page')).toHaveAttribute('data-domain', 'VISA');
    const checkoutUrl = page.url();

    await chooseScenario(page, 'DECLINE');
    await page.getByTestId('pay-button').click();
    await expect(page.getByTestId('payment-status')).toHaveAttribute('data-status', 'declined');
    await expect(page.getByTestId('payment-declined')).toContainText('Your interview slot is still held');
    await expect(page.getByTestId('booking-confirmation')).toHaveCount(0);
    expect(page.url()).toBe(checkoutUrl);
    const afterDecline = await visaInventory(request, found.slot.slotId);
    expect(afterDecline.filter((unit) => unit.status === 'BOOKED')).toHaveLength(bookedBefore);
    expect(afterDecline.filter((unit) => unit.status === 'HELD')).toHaveLength(1);

    await chooseScenario(page, 'SUCCESS');
    await page.getByTestId('pay-button').click();
    await expect(page.getByTestId('appointment-confirmed-heading')).toHaveText('Appointment confirmed');
    await expect(page.getByTestId('appointment-unit')).toHaveText(unitName);

    expect(payments).toHaveLength(2);
    expect(payments[0]!.key).toBeTruthy();
    expect(payments[1]!.key).not.toBe(payments[0]!.key);
    expect((await payments[0]!.request.response())?.status()).toBe(402);
    expect((await payments[1]!.request.response())?.status()).toBe(201);
    const finalUnits = await visaInventory(request, found.slot.slotId);
    expect(finalUnits.filter((unit) => unit.status === 'BOOKED')).toHaveLength(bookedBefore + 1);
    expect(finalUnits.filter((unit) => unit.status === 'HELD')).toHaveLength(0);
  });

  test('a released interview slot becomes an exclusive offer for the next applicant in line', async ({ page, request }) => {
    test.setTimeout(150_000);
    // Capacity is 2, so two other applicants must hold both units before e2e.bob joins. The demo
    // alice account and e2e.alice only hold and then release (no booking): alice releases first,
    // which turns her unit into e2e.bob's exclusive offer; e2e.alice releases at the end.
    const found = await findOpenVisaSlot(request, {
      categoryCode: 'H-1B',
      users: [USERS.alice, USERS.e2eAlice, USERS.e2eBob],
      minAvailable: 2,
    });
    const slotId = found.slot.slotId;
    const open = found.units.filter((unit) => unit.status === 'AVAILABLE');

    await joinQueueViaApi(request, USERS.alice, slotId);
    await joinQueueViaApi(request, USERS.e2eAlice, slotId);
    const alice = await waitForAdmission(request, USERS.alice, slotId);
    const e2eAlice = await waitForAdmission(request, USERS.e2eAlice, slotId);
    const aliceHold = await holdSeatsViaApi(request, USERS.alice, slotId, [open[0]!.seatId], alice.admission!.admissionId);
    const e2eAliceHold = await holdSeatsViaApi(request, USERS.e2eAlice, slotId, [open[1]!.seatId], e2eAlice.admission!.admissionId);

    try {
      await page.goto(`/appointments/${slotId}`);
      await page.getByTestId('nav-login-button').click();
      await submitLogin(page, USERS.e2eBob);
      await page.getByTestId('join-queue').click();
      const room = page.getByTestId('waiting-room');
      await expect(room).toHaveAttribute('data-state', /^(waiting_for_admission|queue_position_assigned)$/, { timeout: 15_000 });
      const entry = await myQueueEntry(request, USERS.e2eBob, slotId);
      expect(entry.status).toBe('WAITING');
      await expect(page.getByTestId('queue-position')).toHaveText(String(entry.position));

      await releaseHoldViaApi(request, USERS.alice, aliceHold.holdId);
      await expect(room).toHaveAttribute('data-state', 'exclusive_offer', { timeout: 30_000 });
      await expect(page.getByTestId('offer-countdown')).toBeVisible();
      await expect(room).toContainText(/Interview slot \d is reserved for you alone/);
      await page.getByTestId('accept-offer').click();

      await expect(page.getByTestId('checkout-page')).toHaveAttribute('data-domain', 'VISA');
      await chooseScenario(page, 'SUCCESS');
      await page.getByTestId('pay-button').click();
      await expect(page.getByTestId('appointment-confirmed-heading')).toHaveText('Appointment confirmed');
      const bookingId = (await page.getByTestId('booking-confirmation').getAttribute('data-booking-id'))!;
      const booking = await request.get(`/api/bookings/${bookingId}`, { headers: basicAuth(USERS.e2eBob) });
      expect(await booking.json()).toMatchObject({ status: 'CONFIRMED', reservationDomain: 'VISA' });
      expect((await booking.json()).seats.map((seat: { seatId: number }) => seat.seatId)).toEqual([open[0]!.seatId]);
    } finally {
      await releaseHoldViaApi(request, USERS.e2eAlice, e2eAliceHold.holdId);
    }
  });
});
