import { expect, test } from '@playwright/test';
import { createFreshShowtime } from './support/data.ts';

test('the visa experience is at / without a Movies link, and the movie reference app is at /movies', async ({ page, request }) => {
  // Today's seeded showtimes are gone by the evening, so the movie app is checked with a showtime of its own.
  const showtime = await createFreshShowtime(request, 'Coco');
  await page.goto('/');
  await expect(page.getByTestId('landing-headline')).toHaveText('Fair access. Not fastest access.');
  await expect(page.getByTestId('search-input')).toHaveCount(0);

  await expect(page.getByTestId('nav-movies')).toHaveCount(0);
  await page.getByTestId('nav-appointments').click();
  await expect(page.getByTestId('category-options')).toBeVisible();
  await expect(page.getByTestId('nav-movies')).toHaveCount(0);

  await page.goto('/movies');
  await expect(page.getByTestId('nav-movies')).toBeVisible();
  await expect(page.getByTestId('search-input')).toBeVisible();
  await page.goto(`/movies?city=${showtime.cityId}&date=${showtime.localDate}`);
  await expect(page.locator(`[data-testid="showtime-chip"][data-showtime-id="${showtime.showtimeId}"]`)).toBeVisible();

  await page.getByTestId('nav-appointments').click();
  await expect(page).toHaveURL((url) => url.pathname === '/appointments');
  await expect(page.getByTestId('category-options')).toBeVisible();
});
