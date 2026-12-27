import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { trackPageErrors } from './page-errors';

/**
 * Headless-Chromium WebGL smoke tests (#54). They exercise the real DioramaRenderer through
 * SwiftShader, so they stay short: one Howitzer shot, one AI turn, one mount per fixture.
 * Selectors use the HUD's `data-*` hooks and its visible text, never render internals.
 */

// Always pass an explicit seed rather than relying on the blank Match-Start seed default.
const SMOKE_SEED = '4242';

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
  await expect(statusBanner(page)).toHaveText('Turn 1 · NORTH');

  // Fire one Howitzer shot with the default aim.
  await page.locator('[data-unit-card="north-howitzer"]').click();
  await expect(page.locator('[data-unit-card="north-howitzer"]')).toHaveAttribute(
    'data-unit-selected',
    'true',
  );
  const fireButton = page.locator('[data-hud-action="fire"]');
  await expect(fireButton).toBeEnabled();
  await fireButton.click();

  // Playback runs, then hands control back with the Howitzer spent for this turn.
  await expect(page.locator('[data-hud-fire-status]')).not.toHaveText('READY');
  await expectPlaybackIdle(page);
  await expect(statusBanner(page)).toHaveText('Turn 1 · NORTH');

  // End the turn and wait for the AI turn to resolve back to the player.
  const endTurnButton = page.locator('[data-hud-action="end-turn"]');
  await expect(endTurnButton).toBeEnabled();
  // One Command Pip is left, so the first click only asks.
  await expect(page.locator('[data-hud-command-pips]')).toHaveAttribute('data-pips-left', '2');
  await endTurnButton.click();
  await expect(endTurnButton).toHaveText('Leave 2 ◆ unspent?');
  await endTurnButton.click();
  await expect(statusBanner(page)).toHaveText('Turn 2 · NORTH', { timeout: 150_000 });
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
      await expect(statusBanner(page)).toHaveText(/^Turn \d+ · (NORTH|SOUTH)$/);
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

  test('1280px desktop HUD stays single-line in the top bar and aligns battery cards cleanly', async ({
    page,
  }) => {
    const errors = await trackPageErrors(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/?fixture=counter-battery-radar');
    await expect(page.locator('[data-hud-root]')).toBeVisible();

    // Overclock so the Radar Truck card displays HIGH-GAIN next to "Radar Truck".
    await page.locator('[data-hud-action="overclock-card"]').click();
    await expect(page.locator('[data-unit-badge="north-radar"]')).toHaveText('HIGH-GAIN');

    const metrics = await page.evaluate(() => {
      const box = (sel: string) => document.querySelector<HTMLElement>(sel)!.getBoundingClientRect();
      const boxes = (sel: string) =>
        [...document.querySelectorAll<HTMLElement>(sel)].map((el) => el.getBoundingClientRect());
      return {
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        statusHeight: box('[data-hud-status]').height,
        diffHeight: box('[data-hud-action="open-match-start"]').height,
        windSpeedHeight: box('[data-wind-speed]').height,
        enemySlotHeights: boxes('.cb-enemy-slot').map((r) => r.height),
        enemySlotTops: boxes('.cb-enemy-slot').map((r) => Math.round(r.top)),
        radarTitleHeight: box('[data-unit-card="north-radar"] .cb-unit-card__title').height,
        howCard: box('[data-unit-card="north-howitzer"]'),
        mlrsCard: box('[data-unit-card="north-mlrs"]'),
        radarSlot: box('.cb-unit-slot'),
      };
    });

    expect(metrics.overflow).toBeLessThanOrEqual(0);
    expect(metrics.statusHeight).toBeLessThan(40);
    expect(metrics.diffHeight).toBeLessThan(36);
    expect(metrics.windSpeedHeight).toBeLessThan(24);
    expect(Math.max(...metrics.enemySlotHeights)).toBeLessThan(36);
    expect(new Set(metrics.enemySlotTops).size).toBe(1);
    expect(metrics.radarTitleHeight).toBeLessThan(22);
    // Cards align at the bottom edge and shorter gun cards don't stretch to match Radar + Overclock.
    expect(Math.abs(metrics.howCard.bottom - metrics.radarSlot.bottom)).toBeLessThanOrEqual(1);
    expect(Math.abs(metrics.mlrsCard.bottom - metrics.radarSlot.bottom)).toBeLessThanOrEqual(1);
    expect(metrics.mlrsCard.height).toBeLessThan(metrics.radarSlot.height - 10);

    expect(errors, errors.join('\n')).toEqual([]);
  });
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
