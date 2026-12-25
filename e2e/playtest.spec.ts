import { expect, test, type Locator, type Page } from '@playwright/test';
import { trackPageErrors } from './page-errors';

/**
 * Multi-turn browser playtest (#121), run with `npm run test:e2e:playtest`. It plays several full
 * rounds through the real renderer and HUD on a fixed seed: Scoot, fire, end turn, enemy turn.
 * The smoke test covers one turn; this one is for what only builds up over several, such as GPU
 * buffers that are never freed or a HUD that stops handing control back.
 */

// A seed whose first rounds leave both player Units alive, so every round can Scoot and fire.
const SEED = '50';
const ROUNDS = 5;

/** The rings and the Lock chevrons. Three enemy Units can put anything from 0 to 3 zones on show. */
const BUFFERS_PER_ORIGIN_ZONE = 2;

/** Counts live WebGL buffers from page load on. */
async function countGlBuffers(page: Page): Promise<() => Promise<number>> {
  await page.addInitScript(() => {
    const live = new Set<WebGLBuffer>();
    const proto = WebGL2RenderingContext.prototype;
    const { createBuffer, deleteBuffer } = proto;
    proto.createBuffer = function () {
      const buffer = createBuffer.call(this);
      live.add(buffer);
      return buffer;
    };
    proto.deleteBuffer = function (buffer) {
      if (buffer) live.delete(buffer);
      deleteBuffer.call(this, buffer);
    };
    Object.assign(window, { liveGlBuffers: live });
  });
  return () =>
    page.evaluate(() => (window as unknown as { liveGlBuffers: Set<WebGLBuffer> }).liveGlBuffers.size);
}

/** Lets the render loop draw, so buffers for the current state exist and stale ones are gone. */
const renderFrames = (page: Page, count: number) =>
  page.evaluate(
    (n) =>
      new Promise<void>((resolve) => {
        const step = (left: number) => (left === 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
        step(n);
      }),
    count,
  );

/** Hovers a grid over the diorama until the HUD offers a real Scoot, then clicks there. */
async function scootSomewhere(page: Page, budget: Locator): Promise<void> {
  const before = await budget.textContent();
  const hover = page.locator('[data-hud-scoot-hover]');
  for (let y = 240; y <= 520; y += 40) {
    for (let x = 300; x <= 900; x += 60) {
      await page.mouse.move(x, y);
      await renderFrames(page, 1);
      const metres = /Path (\d+(?:\.\d+)?) m/.exec((await hover.textContent()) ?? '')?.[1];
      if (metres === undefined || Number(metres) < 4) continue;
      await page.mouse.click(x, y);
      await expect(budget).not.toHaveText(before!);
      return;
    }
  }
  throw new Error('No reachable Scoot destination under the pointer grid.');
}

test('plays several full rounds with a responsive HUD and flat GPU buffers', async ({ page }) => {
  const errors = await trackPageErrors(page);
  const liveBuffers = await countGlBuffers(page);
  const status = page.locator('[data-hud-status]');
  const dock = page.locator('[data-hud-fire-dock]');
  const fire = page.locator('[data-hud-action="fire"]');
  const endTurn = page.locator('[data-hud-action="end-turn"]');
  const budget = page.locator('[data-hud-scoot-budget]');
  const idle = () => expect(dock).toHaveAttribute('data-playback-active', 'false', { timeout: 120_000 });

  await page.goto('/');
  await page.locator('[data-match-start-seed]').fill(SEED);
  await page.locator('[data-hud-action="start-match"]').click();
  await expect(status).toHaveText('Turn 1 · NORTH');

  const originZones = page.locator('[data-intel-kind="origin_zone"]');
  const buffersAfterShot: number[] = [];
  for (let round = 1; round <= ROUNDS; round += 1) {
    await page.locator('[data-unit-card="north-howitzer"]').click();
    await page.keyboard.press('1');
    await page.waitForTimeout(1_500); // The camera eases to the friendly sector.
    await page.locator('[data-hud-mode-btn="scoot"]').click();
    await scootSomewhere(page, budget);
    await idle();

    await page.locator('[data-hud-mode-btn="aim"]').click();
    await expect(fire).toBeEnabled();
    await fire.click();
    await expect(dock).toHaveAttribute('data-playback-active', 'true');
    await idle();
    await expect(fire).toBeDisabled();
    await renderFrames(page, 3);
    const zonesOnShow = await originZones.count();
    buffersAfterShot.push((await liveBuffers()) - BUFFERS_PER_ORIGIN_ZONE * zonesOnShow);

    await expect(endTurn).toBeEnabled();
    await endTurn.click();
    // Scoot + Fire leaves the third Command Pip, so End Turn asks once.
    await expect(endTurn).toHaveText('Leave 1 ◆ unspent?');
    await endTurn.click();
    await expect(status).toHaveText(`Turn ${round + 1} · NORTH`, { timeout: 150_000 });
    await idle();
    await expect(endTurn).toBeEnabled();
  }

  // Sampled at the same point of every round, and without the Origin Zones on show, so only an
  // Impact Contact or an L3 ring differs (a buffer or two). A leak of even one buffer per round adds
  // up to more.
  const spread = Math.max(...buffersAfterShot) - Math.min(...buffersAfterShot);
  expect(
    spread,
    `live buffers after each shot, Origin Zones left out: ${buffersAfterShot.join(', ')}`,
  ).toBeLessThan(ROUNDS - 1);
  expect(errors, errors.join('\n')).toEqual([]);
});
