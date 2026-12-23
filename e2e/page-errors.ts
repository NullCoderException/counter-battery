import type { Page } from '@playwright/test';

/**
 * Collects `pageerror`, `console.error` and failed same-origin responses so each test can fail
 * on any of them. The app ships no favicon, so the browser's implicit `/favicon.ico` probe is
 * answered with an empty 204 instead of producing a 404 console error unrelated to the app.
 */
export async function trackPageErrors(page: Page): Promise<string[]> {
  const errors: string[] = [];
  await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204, body: '' }));
  page.on('response', (res) => {
    if (res.status() >= 400) {
      errors.push(`HTTP ${res.status()}: ${res.url()}`);
    }
  });
  page.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push(`console.error: ${msg.text()}`);
    }
  });
  return errors;
}
