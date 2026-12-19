import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

/**
 * Headless-Chromium WebGL smoke tests (#54). They exercise the real DioramaRenderer through
 * SwiftShader, so they stay short: one Howitzer shot, one AI turn, one mount per fixture.
 * Selectors use the HUD's `data-*` hooks and its visible text, never render internals.
 */

// Always pass an explicit seed rather than relying on the blank Match-Start seed default.
const SMOKE_SEED = '4242';

/**
 * Collects `pageerror`, `console.error` and failed same-origin responses so each test can fail
 * on any of them. The app ships no favicon, so the browser's implicit `/favicon.ico` probe is
 * answered with an empty 204 instead of producing a 404 console error unrelated to the app.
 */
async function trackPageErrors(page: Page): Promise<string[]> {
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

/** Every `?fixture=` route the dev harness knows, read from its source so new ones are picked up. */
function listFixtureRoutes(): string[] {
  const source = readFileSync(new URL('../src/app/fixture-harness.ts', import.meta.url), 'utf8');
  const names = new Set<string>(['match-start']); // handled in the coordinator, not the switch
  for (const match of source.matchAll(/case '([a-z0-9-]+)':/g)) {
    names.add(match[1]!);
  }
  return [...names].sort();
}

const statusBanner = (page: Page) => page.locator('[data-hud-status]');
const fireDock = (page: Page) => page.locator('[data-hud-fire-dock]');
const dioramaCanvas = (page: Page) => page.locator('#diorama-root canvas');

async function expectPlaybackIdle(page: Page, timeout = 120_000): Promise<void> {
  await expect(fireDock(page)).toHaveAttribute('data-playback-active', 'false', { timeout });
}

test('plays one Howitzer shot and one AI turn from the Match-Start modal', async ({ page }) => {
  const errors = await trackPageErrors(page);

  await page.goto('/');
  await expect(dioramaCanvas(page)).toHaveCount(1);
  // The diorama really rendered through WebGL (SwiftShader), not a blank fallback canvas.
  const hasWebGl = await dioramaCanvas(page).evaluate(
    (canvas) => (canvas as HTMLCanvasElement).getContext('webgl2') !== null,
  );
  expect(hasWebGl).toBe(true);

  const modal = page.locator('[data-match-start-modal]');
  await expect(modal).toBeVisible();
  await page.locator('[data-match-start-seed]').fill(SMOKE_SEED);
  await modal.locator('[data-hud-action="start-match"]').click();
  await expect(modal).toBeHidden();
  await expect(statusBanner(page)).toHaveText('Turn 1 · PLAYER');

  // Fire one Howitzer shot with the default aim.
  await page.locator('[data-unit-card="player-howitzer"]').click();
  await expect(page.locator('[data-unit-card="player-howitzer"]')).toHaveAttribute(
    'data-unit-selected',
    'true',
  );
  const fireButton = page.locator('[data-hud-action="fire"]');
  await expect(fireButton).toBeEnabled();
  await fireButton.click();

  // Playback runs, then hands control back with the Howitzer spent for this turn.
  await expect(page.locator('[data-hud-fire-status]')).not.toHaveText('READY');
  await expectPlaybackIdle(page);
  await expect(statusBanner(page)).toHaveText('Turn 1 · PLAYER');

  // End the turn and wait for the AI turn to resolve back to the player.
  const endTurnButton = page.locator('[data-hud-action="end-turn"]');
  await expect(endTurnButton).toBeEnabled();
  await endTurnButton.click();
  await expect(statusBanner(page)).toHaveText('Turn 2 · PLAYER', { timeout: 150_000 });
  await expectPlaybackIdle(page);
  await expect(endTurnButton).toBeEnabled();

  expect(errors, errors.join('\n')).toEqual([]);
});

test.describe('dev ?fixture= routes', () => {
  const fixtures = listFixtureRoutes();

  test('fixture list is discovered from the harness', () => {
    expect(fixtures).toEqual(
      expect.arrayContaining(['match-start', 'walking-skeleton', 'counter-battery-radar']),
    );
  });

  for (const fixture of fixtures) {
    test(`?fixture=${fixture} mounts without errors`, async ({ page }) => {
      const errors = await trackPageErrors(page);

      await page.goto(`/?fixture=${fixture}`);
      await expect(dioramaCanvas(page)).toHaveCount(1);
      await expect(page.locator('[data-hud-root]')).toBeVisible();
      await expect(statusBanner(page)).toHaveText(/^Turn \d+ · (PLAYER|AI)$/);
      if (fixture === 'match-start') {
        await expect(page.locator('[data-match-start-modal]')).toBeVisible();
      }
      // Auto-firing fixtures (e.g. walking-skeleton-crater) must finish their playback cleanly.
      await expectPlaybackIdle(page);
      // Let a few SwiftShader frames render so late render-loop errors surface.
      await page.waitForTimeout(1_000);

      expect(errors, errors.join('\n')).toEqual([]);
    });
  }
});

test('?fixture=audio soundboard plays every sound without errors', async ({ page }) => {
  const errors = await trackPageErrors(page);

  await page.goto('/?fixture=audio');
  const board = page.locator('[data-audio-soundboard]');
  await expect(board).toBeVisible();
  // The soundboard is a page of its own: no match and no diorama are mounted.
  await expect(dioramaCanvas(page)).toHaveCount(0);

  const sounds = board.locator('[data-sound]');
  const count = await sounds.count();
  expect(count).toBeGreaterThanOrEqual(6);
  for (let i = 0; i < count; i += 1) {
    await sounds.nth(i).click();
  }
  // With a real AudioContext (headless Chromium has one) the readout names the last voice.
  const hasAudio = await page.evaluate(() => typeof AudioContext === 'function');
  if (hasAudio) {
    await expect(page.locator('[data-soundboard-readout]')).toContainText('Last voice:');
  }

  // Mute and volume persist across a reload.
  await board.locator('[data-soundboard-action="toggle-mute"]').click();
  await page.locator('[data-soundboard-volume]').fill('40');
  await page.reload();
  await expect(page.locator('[data-soundboard-action="toggle-mute"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('[data-soundboard-volume]')).toHaveValue('40');
  // Let the staggered Salvo buttons and any late audio callbacks finish.
  await page.waitForTimeout(1_500);

  expect(errors, errors.join('\n')).toEqual([]);
});
