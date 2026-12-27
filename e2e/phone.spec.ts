import { expect, test, type Locator, type Page } from '@playwright/test';
import { trackPageErrors } from './page-errors';

/**
 * Phone smoke test: the whole HUD must fit a phone screen in both orientations, and the match
 * must be playable by touch alone. Runs in the same SwiftShader Chromium as the desktop smoke
 * test, with a phone-sized touch viewport.
 */
const PHONE_SEED = '4242';

const PORTRAIT = { width: 390, height: 844 };
const LANDSCAPE = { width: 844, height: 390 };

test.use({ hasTouch: true, isMobile: true, viewport: PORTRAIT });

async function expectInsideViewport(page: Page, locator: Locator, name: string): Promise<void> {
  await expect(locator, name).toBeVisible();
  const box = await locator.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box, name).not.toBeNull();
  expect(box!.x, `${name} left`).toBeGreaterThanOrEqual(0);
  expect(box!.y, `${name} top`).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width, `${name} right`).toBeLessThanOrEqual(viewport.width);
  expect(box!.y + box!.height, `${name} bottom`).toBeLessThanOrEqual(viewport.height);
}

async function expectHudFits(page: Page, order: 'fire' | 'overclock' = 'fire'): Promise<void> {
  for (const selector of [
    '[data-hud-status]',
    '[data-hud-action="toggle-settings"]',
    '[data-hud-action="toggle-hotkeys"]',
    '[data-unit-card="north-howitzer"]',
    '[data-unit-card="north-mlrs"]',
    '[data-unit-card="north-radar"]',
    '[data-enemy-unit="south-radar"]',
    '[data-hud-fire-dock]',
    '[data-hud-mode-btn="scoot"]',
    '[data-hud-command-pips]',
    `[data-hud-action="${order}"]`,
    '[data-hud-action="end-turn"]',
  ]) {
    await expectInsideViewport(page, page.locator(selector), selector);
  }
  // Nothing makes the page itself scroll sideways.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function expectPortraitClearance(page: Page, minFraction = 0.5): Promise<number> {
  const topBox = await page.locator('[data-hud-top]').boundingBox();
  const bottomBox = await page.locator('[data-hud-bottom]').boundingBox();
  const viewport = page.viewportSize()!;
  expect(topBox, 'top chrome').not.toBeNull();
  expect(bottomBox, 'bottom chrome').not.toBeNull();
  const topBottom = topBox!.y + topBox!.height;
  const clearance = bottomBox!.y - topBottom;
  expect(clearance, 'no overlap between top and bottom HUD').toBeGreaterThan(0);
  expect(
    clearance,
    `portrait battlefield clearance (${Math.round(clearance)}px / ${viewport.height}px)`,
  ).toBeGreaterThanOrEqual(viewport.height * minFraction);
  return clearance;
}

const readAzimuth = (page: Page) => page.locator('.cb-aim-field__input').first().inputValue();

test('a phone can start a match, see every control and play a turn by touch', async ({ page }) => {
  const errors = await trackPageErrors(page);

  // Landscape first: the Match-Start dialog must keep Start Match on screen.
  await page.setViewportSize(LANDSCAPE);
  await page.goto('/');
  const modal = page.locator('[data-match-start-modal]');
  await expect(modal).toBeVisible();
  await expectInsideViewport(page, modal.locator('[data-hud-action="start-match"]'), 'Start Match');

  await page.setViewportSize(PORTRAIT);
  await expectInsideViewport(page, modal.locator('[data-hud-action="start-match"]'), 'Start Match');
  await page.locator('[data-match-start-seed]').fill(PHONE_SEED);
  await modal.locator('[data-hud-action="start-match"]').tap();
  await expect(modal).toBeHidden();
  await expect(page.locator('[data-hud-status]')).toHaveText('Turn 1 · NORTH');

  await expectHudFits(page);
  // Turn 1 has no previous shot, so the Prev row stays collapsed and the 3D diorama gets >= 50% height.
  await expect(page.locator('[data-hud-prev-bar]')).toBeHidden();
  await expectPortraitClearance(page, 0.5);

  await page.setViewportSize(LANDSCAPE);
  await expectHudFits(page);
  await page.setViewportSize(PORTRAIT);
  await expectHudFits(page);
  await expectPortraitClearance(page, 0.5);

  // The Radar Truck has Overclock where a gun has Fire (issue #112).
  await page.locator('[data-unit-card="north-radar"]').tap();
  await expectHudFits(page, 'overclock');
  await expectPortraitClearance(page, 0.5);
  await page.setViewportSize(LANDSCAPE);
  await expectHudFits(page, 'overclock');
  await page.setViewportSize(PORTRAIT);
  await page.locator('[data-unit-card="north-howitzer"]').tap();

  // A tap on the Battlefield aims the selected Howitzer.
  const before = await readAzimuth(page);
  await page.touchscreen.tap(250, 300);
  await expect.poll(() => readAzimuth(page)).not.toBe(before);

  // Fire and end the turn with taps.
  const fireDock = page.locator('[data-hud-fire-dock]');
  await page.locator('[data-hud-action="fire"]').tap();
  await expect(page.locator('[data-hud-fire-status]')).not.toHaveText('READY');
  await expect(fireDock).toHaveAttribute('data-playback-active', 'false', { timeout: 120_000 });
  // A second tap confirms leaving a Command Pip unspent. The longer question still has to fit.
  const endTurn = page.locator('[data-hud-action="end-turn"]');
  await endTurn.tap();
  await expect(endTurn).toHaveText('Leave 2 ◆ unspent?');
  await expectHudFits(page);
  await endTurn.tap();
  await expect(page.locator('[data-hud-status]')).toHaveText('Turn 2 · NORTH', { timeout: 150_000 });

  // On Turn 2 the Howitzer has a previous shot, so the Prev bar appears while still keeping clearance.
  await page.locator('[data-unit-card="north-howitzer"]').tap();
  await page.locator('[data-hud-mode-btn="aim"]').tap();
  await expect(page.locator('[data-hud-prev-bar]')).toBeVisible();
  await expectHudFits(page);
  await expectPortraitClearance(page, 0.45);

  // Overclocking the Radar Truck by touch updates both the dock button and the top radar status pill.
  await page.locator('[data-unit-card="north-radar"]').tap();
  const overclockBtn = page.locator('[data-hud-action="overclock"]');
  await expect(overclockBtn).toBeEnabled();
  await overclockBtn.tap();
  await expect(overclockBtn).toHaveText('Overclocked');
  await expect(page.locator('[data-hud-radar-status]')).toHaveAttribute(
    'data-radar-status',
    'overclocked',
  );
  await expectInsideViewport(page, page.locator('[data-hud-radar-status]'), 'radar status');
  await expectHudFits(page, 'overclock');
  await expectPortraitClearance(page, 0.5);

  expect(errors, errors.join('\n')).toEqual([]);
});
