import { expect, test, type Page, type Request } from '@playwright/test';
import { USERS, basicAuth, holdSeatsViaApi, joinQueueViaApi, myQueueEntry, releaseHoldViaApi, waitForAdmission, waitForOffer } from './support/data.ts';
import { chooseScenario, expectNoCinemaWording, longDate, reserveFirstOpenUnit, signInFromHeader, submitLogin, usd } from './support/ui.ts';
import { createVisaSlot, istDate, istRange, lateBand, payViaApi, visaInventory } from './support/visa.ts';

// Every test schedules its own slot (support/visa.ts), so tests never share inventory or queues.

const BOOKING_REFERENCE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/;
const DISCLAIMER = /not affiliated with the U\.S\. Department of State/;

function paymentRequests(page: Page) {
  const sent: Array<{ key: string | null; request: Request }> = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/holds\/[^/]+\/payment$/.test(request.url())) {
      sent.push({ key: request.headers()['idempotency-key'] ?? null, request });
    }
  });
  return sent;
}

function nextMonth(month: string): string {
  const [year = 1970, index = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(year, index, 1)).toISOString().slice(0, 7);
}

test.describe('FairShot visa appointments', () => {
  test('landing to discovery to waiting room, admitted, reserved, paid, and confirmed with appointment wording that survives a reload', async ({ page, request }) => {
    test.setTimeout(120_000);
    const fixture = await createVisaSlot(request, { category: 'F-1', when: 'soon', protect: lateBand() });

    await page.goto('/');
    await expect(page.getByTestId('landing-headline')).toHaveText('Fair access. Not fastest access.');
    await expect(page.getByTestId('illustration-label')).toContainText('Illustration');
    await expect(page.getByTestId('visa-disclaimer')).toContainText(DISCLAIMER);
    await page.getByTestId('landing-find-appointments').click();

    await expect(page).toHaveURL(/\/appointments$/);
    await page.getByTestId('category-option-F-1').click();
    await page.getByTestId(`consulate-option-${fixture.slot.consulate.id}`).click();
    for (let month = istDate(0).slice(0, 7); month < fixture.date.slice(0, 7); month = nextMonth(month)) {
      await page.getByTestId('calendar-next').click();
    }
    const day = page.getByTestId(`calendar-day-${fixture.date}`);
    await expect(day).toHaveAttribute('data-has-slots', 'true');
    await day.click();
    await expect(page.getByTestId('selected-date')).toHaveText(longDate(fixture.date));
    const card = page.locator(`[data-testid="slot-card"][data-slot-id="${fixture.slotId}"]`);
    await expect(card.getByTestId('slot-time')).toHaveText(istRange(fixture.slot));
    await expect(card.getByTestId('slot-protected')).toBeVisible();
    await expect(card.getByTestId('slot-availability')).toHaveText('2 of 2 open');
    await card.getByTestId(`slot-open-${fixture.slotId}`).click();

    await expect(page).toHaveURL(new RegExp(`/appointments/${fixture.slotId}$`));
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
    await expect(page.getByTestId('appointment-time')).toHaveText(istRange(fixture.slot));
    await expect(page.getByTestId('appointment-consulate')).toContainText(fixture.slot.consulate.name);
    await expect(page.getByTestId('ticket-total')).toHaveText(usd(185));
    await expect(page.getByTestId('visa-disclaimer')).toContainText(DISCLAIMER);
    await expectNoCinemaWording(page);
    const bookingId = (await confirmation.getAttribute('data-booking-id'))!;
    const reference = (await page.getByTestId('booking-reference').textContent())!;
    const booking = await request.get(`/api/bookings/${bookingId}`, { headers: basicAuth(USERS.e2eAlice) });
    expect(await booking.json()).toMatchObject({ status: 'CONFIRMED', reservationDomain: 'VISA', showtimeId: fixture.slotId });

    // A reload drops the in-memory session; the wording comes back from the persisted booking.
    await page.reload();
    await page.getByTestId('confirmation-sign-in-button').click();
    await submitLogin(page, USERS.e2eAlice);
    await expect(page.getByTestId('appointment-confirmed-heading')).toHaveText('Appointment confirmed');
    await expect(page.getByTestId('booking-reference')).toHaveText(reference);
    await expectNoCinemaWording(page);

    await page.getByTestId('confirmation-my-tickets').click();
    const historyCard = page.locator(`[data-testid="appointment-card"][data-booking-id="${bookingId}"]`);
    await expect(historyCard.getByTestId('appointment-card-reference')).toHaveText(reference);
    await expect(historyCard.getByTestId('appointment-card-when')).toContainText('IST');
  });

  test('a declined appointment payment books nothing and a retry books exactly once', async ({ page, request }) => {
    test.setTimeout(90_000);
    const fixture = await createVisaSlot(request, { category: 'B1-B2', protect: lateBand() });
    const payments = paymentRequests(page);

    await page.goto(`/appointments/${fixture.slotId}`);
    await signInFromHeader(page, USERS.e2eBob);
    await page.getByTestId('join-queue').click();
    await expect(page.getByTestId('waiting-room')).toHaveAttribute('data-state', 'admitted', { timeout: 30_000 });
    const unitName = await reserveFirstOpenUnit(page);
    const checkoutUrl = page.url();

    await chooseScenario(page, 'DECLINE');
    await page.getByTestId('pay-button').click();
    await expect(page.getByTestId('payment-status')).toHaveAttribute('data-status', 'declined');
    await expect(page.getByTestId('payment-declined')).toContainText('Your interview slot is still held');
    expect(page.url()).toBe(checkoutUrl);
    expect((await visaInventory(request, fixture.slotId)).map((unit) => unit.status).sort()).toEqual(['AVAILABLE', 'HELD']);

    await chooseScenario(page, 'SUCCESS');
    await page.getByTestId('pay-button').click();
    await expect(page.getByTestId('appointment-confirmed-heading')).toHaveText('Appointment confirmed');
    await expect(page.getByTestId('appointment-unit')).toHaveText(unitName);

    expect(payments).toHaveLength(2);
    expect(payments[0]!.key).toBeTruthy();
    expect(payments[1]!.key).not.toBe(payments[0]!.key);
    expect((await payments[0]!.request.response())?.status()).toBe(402);
    expect((await payments[1]!.request.response())?.status()).toBe(201);
    expect((await visaInventory(request, fixture.slotId)).map((unit) => unit.status).sort()).toEqual(['AVAILABLE', 'BOOKED']);
  });

  test('a provider timeout shows an unconfirmed payment in appointment terms and resolves to one booking without a second charge', async ({ page, request }) => {
    test.setTimeout(90_000);
    const fixture = await createVisaSlot(request, { category: 'H-1B', protect: lateBand() });
    const payments = paymentRequests(page);
    const polls: string[] = [];
    page.on('request', (sent) => {
      if (sent.method() === 'GET' && /\/api\/payments\/[^/]+$/.test(sent.url())) polls.push(sent.url());
    });

    await page.goto(`/appointments/${fixture.slotId}`);
    await signInFromHeader(page, USERS.e2eAlice);
    await page.getByTestId('join-queue').click();
    await expect(page.getByTestId('waiting-room')).toHaveAttribute('data-state', 'admitted', { timeout: 30_000 });
    await reserveFirstOpenUnit(page);

    await chooseScenario(page, 'TIMEOUT');
    await page.getByTestId('pay-button').click();
    // UNKNOWN is never treated as a decline: the page confirms the outcome with the provider.
    await expect(page.getByTestId('payment-status')).toHaveAttribute('data-status', 'pending');
    await expect(page.getByTestId('payment-pending')).toContainText('Confirming your payment');
    await expect(page.getByTestId('payment-pending')).not.toContainText(/seat|ticket/i);
    await expect(page.getByTestId('payment-declined')).toHaveCount(0);

    await expect(page.getByTestId('appointment-confirmed-heading')).toHaveText('Appointment confirmed', { timeout: 30_000 });
    expect(payments).toHaveLength(1);
    expect(polls.length).toBeGreaterThan(0);
    const bookingId = (await page.getByTestId('booking-confirmation').getAttribute('data-booking-id'))!;
    const booking = await request.get(`/api/bookings/${bookingId}`, { headers: basicAuth(USERS.e2eAlice) });
    expect(await booking.json()).toMatchObject({ status: 'CONFIRMED', reservationDomain: 'VISA', totalAmount: 185 });
    expect((await visaInventory(request, fixture.slotId)).map((unit) => unit.status).sort()).toEqual(['AVAILABLE', 'BOOKED']);
  });

  test('a released interview slot becomes an exclusive offer that the next applicant accepts and books', async ({ page, request }) => {
    test.setTimeout(120_000);
    // A one-unit slot makes the release scarce with two applicants: e2e.alice is admitted and
    // holds the only unit while e2e.bob waits; alice releases (no booking) and bob gets the offer.
    const fixture = await createVisaSlot(request, { category: 'F-1', units: 1, protect: lateBand() });
    const slotId = fixture.slotId;
    await joinQueueViaApi(request, USERS.e2eAlice, slotId);
    const alice = await waitForAdmission(request, USERS.e2eAlice, slotId);
    const aliceHold = await holdSeatsViaApi(request, USERS.e2eAlice, slotId, [fixture.units[0]!.seatId], alice.admission!.admissionId);

    await page.goto(`/appointments/${slotId}`);
    await signInFromHeader(page, USERS.e2eBob);
    await page.getByTestId('join-queue').click();
    const room = page.getByTestId('waiting-room');
    await expect(room).toHaveAttribute('data-state', /^(waiting_for_admission|queue_position_assigned)$/, { timeout: 15_000 });
    const entry = await myQueueEntry(request, USERS.e2eBob, slotId);
    expect(entry.status).toBe('WAITING');
    await expect(page.getByTestId('queue-position')).toHaveText(String(entry.position));

    await releaseHoldViaApi(request, USERS.e2eAlice, aliceHold.holdId);
    await expect(room).toHaveAttribute('data-state', 'exclusive_offer', { timeout: 30_000 });
    await expect(page.getByTestId('offer-countdown')).toBeVisible();
    await expect(room).toContainText('Interview slot 1 is reserved for you alone');
    await page.getByTestId('accept-offer').click();

    await expect(page.getByTestId('checkout-page')).toHaveAttribute('data-domain', 'VISA');
    await chooseScenario(page, 'SUCCESS');
    await page.getByTestId('pay-button').click();
    await expect(page.getByTestId('appointment-confirmed-heading')).toHaveText('Appointment confirmed');
    const bookingId = (await page.getByTestId('booking-confirmation').getAttribute('data-booking-id'))!;
    const booking = (await (await request.get(`/api/bookings/${bookingId}`, { headers: basicAuth(USERS.e2eBob) })).json()) as {
      status: string;
      reservationDomain: string;
      seats: Array<{ seatId: number }>;
    };
    expect(booking).toMatchObject({ status: 'CONFIRMED', reservationDomain: 'VISA' });
    expect(booking.seats.map((seat) => seat.seatId)).toEqual([fixture.units[0]!.seatId]);
  });

  test('after a hold ends the waiting room offers checkout only while the hold is active, then says released or confirmed', async ({ browser, page, request }) => {
    test.setTimeout(120_000);
    // One unit, so e2e.alice's release goes to e2e.bob as an exclusive offer rather than back to open inventory.
    const fixture = await createVisaSlot(request, { category: 'B1-B2', units: 1, protect: lateBand() });
    const slotId = fixture.slotId;
    const room = page.getByTestId('waiting-room');

    await page.goto(`/appointments/${slotId}`);
    await signInFromHeader(page, USERS.e2eAlice);
    await page.getByTestId('join-queue').click();
    await expect(room).toHaveAttribute('data-state', 'admitted', { timeout: 30_000 });
    await reserveFirstOpenUnit(page);
    await joinQueueViaApi(request, USERS.e2eBob, slotId);

    // Back on the slot page during the hold: the only way forward is the existing checkout.
    await page.goBack();
    await expect(room).toHaveAttribute('data-state', 'entitlement_consumed');
    await expect(room).toHaveAttribute('data-outcome', 'active');
    await expect(room).toContainText('Finish your checkout');
    await expect(page.getByTestId('consumed-hold-countdown')).toBeVisible();
    await expect(page.getByTestId('reservation-panel')).toHaveCount(0);
    await page.getByTestId('resume-checkout').click();
    await expect(page.getByTestId('checkout-page')).toHaveAttribute('data-domain', 'VISA');

    // Releasing returns to the slot page, which no longer offers a checkout.
    await page.getByTestId('release-hold-button').click();
    await expect(page).toHaveURL(new RegExp(`/appointments/${slotId}$`));
    await expect(room).toHaveAttribute('data-outcome', 'released');
    await expect(room).toContainText('Hold released');
    await expect(room).toContainText('No payment was taken');
    await expect(room).not.toContainText('Finish the simulated checkout');
    await expect(page.getByTestId('resume-checkout')).toHaveCount(0);
    await expect(page.getByTestId('reservation-panel')).toHaveCount(0);
    await expectNoCinemaWording(page);

    // The released unit is offered to bob alone; once he pays, his slot page shows the confirmed appointment.
    await waitForOffer(request, USERS.e2eBob, slotId);
    const accept = await request.post(`/api/showtimes/${slotId}/offer`, { headers: basicAuth(USERS.e2eBob) });
    expect(accept.status(), await accept.text()).toBe(201);
    const bookingId = await payViaApi(request, USERS.e2eBob, ((await accept.json()) as { holdId: string }).holdId);

    const bobContext = await browser.newContext();
    try {
      const bob = await bobContext.newPage();
      await bob.goto(`/appointments/${slotId}`);
      await signInFromHeader(bob, USERS.e2eBob);
      const bobRoom = bob.getByTestId('waiting-room');
      await expect(bobRoom).toHaveAttribute('data-outcome', 'confirmed');
      await expect(bobRoom).toContainText('Appointment confirmed');
      await expect(bob.getByTestId('resume-checkout')).toHaveCount(0);
      await bob.getByTestId('view-appointment').click();
      await expect(bob).toHaveURL(new RegExp(`/bookings/${bookingId}$`));
      await expect(bob.getByTestId('appointment-confirmed-heading')).toHaveText('Appointment confirmed');
    } finally {
      await bobContext.close();
    }

    // After a reload this tab no longer knows alice's hold; it claims nothing it cannot check.
    await page.reload();
    await signInFromHeader(page, USERS.e2eAlice);
    await expect(room).toHaveAttribute('data-outcome', 'unknown');
    await expect(room).toContainText('Admission used');
    await expect(page.getByTestId('resume-checkout')).toHaveCount(0);
  });
});
