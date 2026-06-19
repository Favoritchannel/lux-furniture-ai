import { expect, test } from '@playwright/test';

test.describe('LUX Furniture Cleaning site', () => {
  test('loads the homepage without layout overflow or console errors', async ({ page }) => {
    const errors = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto('/');

    await expect(page).toHaveTitle(/LUX Furniture Cleaning/i);
    await expect(page.getByRole('heading', { name: /Professional Upholstery Cleaning/i })).toBeVisible();
    await expect(page.getByRole('link', { name: /Get Your Free Quote/i }).first()).toBeVisible();

    const overflowX = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflowX).toBeLessThanOrEqual(2);
    expect(errors).toEqual([]);
  });

  test('contact form validates required fields and keeps the lead path visible', async ({ page }) => {
    await page.goto('/');
    await page.locator('#contact').scrollIntoViewIfNeeded();

    const form = page.locator('#contact form');
    await expect(form.getByLabel('Your Name')).toBeVisible();
    await expect(form.getByLabel('Phone Number')).toBeVisible();
    await expect(form.getByRole('button', { name: /Send My Request/i })).toBeVisible();

    await form.getByRole('button', { name: /Send My Request/i }).click();
    const isValid = await form.evaluate((el) => el.checkValidity());
    expect(isValid).toBe(false);
  });

  test('lead API accepts a valid request and returns ok', async ({ request }) => {
    const response = await request.post('/api/lead', {
      headers: {
        Origin: 'http://127.0.0.1:4173',
        Accept: 'application/json',
        'x-real-ip': `127.0.0.${test.info().workerIndex + 10}`,
      },
      data: {
        name: 'Playwright Test Lead',
        phone: '(234) 555-0100',
        service: 'Automated smoke test - please ignore',
        source: 'playwright-test',
        _t: Date.now() - 3000,
        _event_id: `playwright-${Date.now()}`,
        _gotcha: 'bot',
      },
    });

    await expect(response).toBeOK();
    expect(await response.json()).toEqual({ ok: true });
  });

  test('SEO landing pages load with clean URLs and quote CTAs', async ({ page }) => {
    const paths = [
      '/services/sofa-couch-cleaning-kent-oh',
      '/areas/stow-oh-upholstery-cleaning',
      '/guides/how-much-does-sofa-cleaning-cost-kent-oh',
    ];

    for (const path of paths) {
      await page.goto(path);
      await expect(page.locator('h1')).toBeVisible();
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', new RegExp(path.replaceAll('/', '\\/')));
      await expect(page.getByRole('link', { name: /Get a Free Photo Quote/i }).first()).toBeVisible();
    }
  });
});
