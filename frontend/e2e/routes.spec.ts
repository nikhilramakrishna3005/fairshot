import { expect, test } from '@playwright/test';

test('the visa experience is at / and the movie reference app is at /movies', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('landing-headline')).toHaveText('Fair access. Not fastest access.');
  await expect(page.getByTestId('search-input')).toHaveCount(0);

  await page.getByTestId('nav-movies').click();
  await expect(page).toHaveURL((url) => url.pathname === '/movies');
  await expect(page.getByTestId('search-input')).toBeVisible();
  await expect(page.locator('[data-testid="showtime-chip"]').first()).toBeVisible();

  await page.getByTestId('nav-appointments').click();
  await expect(page).toHaveURL((url) => url.pathname === '/appointments');
  await expect(page.getByTestId('category-options')).toBeVisible();
});
