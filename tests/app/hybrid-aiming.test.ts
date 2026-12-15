// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  ARC_PRESET_ELEVATION_DEG,
  type CameraFocusTarget,
  type DioramaRenderer,
  type InteractionState,
  type PlaybackCue,
  type PointerModifiers,
  type RendererCallbacks,
} from '../../src/contracts/client';
import type { FactionView, ResolutionTimeline } from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';

interface DeferredTimelineCall {
  readonly timeline: ResolutionTimeline;
  readonly onCue: (cue: PlaybackCue) => void;
  resolve(): void;
}

class StubDioramaRenderer implements DioramaRenderer {
  callbacks: RendererCallbacks | null = null;
  readonly syncCalls: Array<{ view: FactionView; interaction: InteractionState }> = [];
  readonly pendingTimelines: DeferredTimelineCall[] = [];
  readonly focusCalls: CameraFocusTarget[] = [];

  mount(_container: HTMLElement, _initialView: FactionView, callbacks: RendererCallbacks): void {
    this.callbacks = callbacks;
  }

  syncView(view: FactionView, interactionState: InteractionState): void {
    this.syncCalls.push({ view, interaction: interactionState });
  }

  playTimeline(timeline: ResolutionTimeline, onCue: (cue: PlaybackCue) => void): Promise<void> {
    return new Promise<void>((resolve) => {
      this.pendingTimelines.push({ timeline, onCue, resolve });
    });
  }

  focusCamera(target: CameraFocusTarget): void {
    this.focusCalls.push(target);
  }

  cancelCinematic(): void {}

  dispose(): void {}
}

const NO_MODS: PointerModifiers = {
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
};

const SHIFT_MODS: PointerModifiers = {
  shiftKey: true,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
};

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('Hybrid 3D aiming, presets, keyboard nudges, prev-shot memory, Clip Risk, and Wind compass (app + HUD seam)', () => {
  let app: AppShellHandle | null = null;
  let dioramaRoot: HTMLDivElement | null = null;
  let hudRoot: HTMLDivElement | null = null;

  afterEach(() => {
    app?.dispose();
    app = null;
    dioramaRoot?.remove();
    hudRoot?.remove();
    dioramaRoot = null;
    hudRoot = null;
  });

  function setupApp(): { stub: StubDioramaRenderer; hudRoot: HTMLDivElement } {
    dioramaRoot = document.createElement('div');
    hudRoot = document.createElement('div');
    document.body.append(dioramaRoot, hudRoot);
    const stub = new StubDioramaRenderer();
    app = bootstrapApp(dioramaRoot, hudRoot, {
      renderer: stub,
      search: '?fixture=walking-skeleton',
    });
    return { stub, hudRoot };
  }

  function latestInteraction(stub: StubDioramaRenderer): InteractionState {
    return stub.syncCalls[stub.syncCalls.length - 1]!.interaction;
  }

  it('supports 3D terrain LMB drag (solveAimForTarget), Shift+LMB elevation bending, and Low/Std/High presets without any range sliders', () => {
    const { stub, hudRoot: root } = setupApp();

    // Slider-free HUD check
    expect(root.querySelectorAll('input[type="range"]')).toHaveLength(0);

    // 1. 3D terrain click/drag to (40, 0, 20) from unit at (0, 0, -80)
    stub.callbacks!.onTerrainClick({ x: 40, y: 0, z: 20 }, NO_MODS);
    const afterDrag = latestInteraction(stub);
    expect(afterDrag.aimPreview?.landingPoint).not.toBeNull();
    expect(afterDrag.aimPreview!.landingPoint!.x).toBeCloseTo(40, 1);
    expect(afterDrag.aimPreview!.landingPoint!.z).toBeCloseTo(20, 1);
    expect(afterDrag.draftAim.elevationDeg).toBe(45);

    // 2. Shift+LMB elevation bend higher while keeping ground target (40, 0, 20) pinned
    stub.callbacks!.onTerrainClick({ x: 40, y: 60, z: 20 }, SHIFT_MODS);
    const afterBendHigh = latestInteraction(stub);
    expect(afterBendHigh.draftAim.elevationDeg).toBeGreaterThan(55);
    expect(afterBendHigh.aimPreview!.landingPoint!.x).toBeCloseTo(40, 1);
    expect(afterBendHigh.aimPreview!.landingPoint!.z).toBeCloseTo(20, 1);

    // Bend lower
    stub.callbacks!.onTerrainClick({ x: 40, y: 12, z: 20 }, SHIFT_MODS);
    const afterBendLow = latestInteraction(stub);
    expect(afterBendLow.draftAim.elevationDeg).toBeLessThan(35);
    expect(afterBendLow.aimPreview!.landingPoint!.x).toBeCloseTo(40, 1);
    expect(afterBendLow.aimPreview!.landingPoint!.z).toBeCloseTo(20, 1);

    // 3. Low / Std / High preset pills set exact ARC_PRESET_ELEVATION_DEG values
    const lowBtn = root.querySelector<HTMLButtonElement>('[data-hud-arc-preset="low"]')!;
    const stdBtn = root.querySelector<HTMLButtonElement>('[data-hud-arc-preset="standard"]')!;
    const highBtn = root.querySelector<HTMLButtonElement>('[data-hud-arc-preset="high"]')!;
    expect(lowBtn).not.toBeNull();
    expect(stdBtn).not.toBeNull();
    expect(highBtn).not.toBeNull();

    highBtn.click();
    expect(latestInteraction(stub).draftAim.elevationDeg).toBe(ARC_PRESET_ELEVATION_DEG.high);
    expect(latestInteraction(stub).arcPreset).toBe('high');
    expect(highBtn.dataset.active).toBe('true');

    lowBtn.click();
    expect(latestInteraction(stub).draftAim.elevationDeg).toBe(ARC_PRESET_ELEVATION_DEG.low);
    expect(latestInteraction(stub).arcPreset).toBe('low');
    expect(lowBtn.dataset.active).toBe('true');

    stdBtn.click();
    expect(latestInteraction(stub).draftAim.elevationDeg).toBe(ARC_PRESET_ELEVATION_DEG.standard);
    expect(latestInteraction(stub).arcPreset).toBe('standard');

    // 4. Micro-steppers support normal (±1) and Shift+click fine (±0.2) steps
    const azInc = root.querySelector<HTMLButtonElement>('[data-hud-step="azimuth-inc"]')!;
    const azBefore = latestInteraction(stub).draftAim.azimuthDeg;
    azInc.dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true }));
    expect(latestInteraction(stub).draftAim.azimuthDeg).toBeCloseTo(
      Math.round((azBefore + 0.2) * 10) / 10,
      5,
    );
  });

  it('applies keyboard nudges (A/D, W/S, Q/E, Shift fine) and strictly suppresses them whenever a numeric HUD input has focus', () => {
    const { stub, hudRoot: root } = setupApp();

    const startAim = { ...latestInteraction(stub).draftAim };

    // Normal nudges
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
    expect(latestInteraction(stub).draftAim.azimuthDeg).toBeCloseTo(startAim.azimuthDeg + 1, 5);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(latestInteraction(stub).draftAim.azimuthDeg).toBeCloseTo(startAim.azimuthDeg, 5);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }));
    expect(latestInteraction(stub).draftAim.elevationDeg).toBeCloseTo(startAim.elevationDeg + 1, 5);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }));
    expect(latestInteraction(stub).draftAim.elevationDeg).toBeCloseTo(startAim.elevationDeg, 5);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }));
    expect(latestInteraction(stub).draftAim.powerPct).toBeCloseTo(startAim.powerPct + 1, 5);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true }));
    expect(latestInteraction(stub).draftAim.powerPct).toBeCloseTo(startAim.powerPct, 5);

    // Fine nudges with Shift held
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'D', shiftKey: true, bubbles: true }),
    );
    expect(latestInteraction(stub).draftAim.azimuthDeg).toBeCloseTo(startAim.azimuthDeg + 0.2, 5);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'W', shiftKey: true, bubbles: true }),
    );
    expect(latestInteraction(stub).draftAim.elevationDeg).toBeCloseTo(
      startAim.elevationDeg + 0.2,
      5,
    );

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'E', shiftKey: true, bubbles: true }),
    );
    expect(latestInteraction(stub).draftAim.powerPct).toBeCloseTo(startAim.powerPct + 0.2, 5);

    // Focus a numeric HUD input -> keyboard nudges MUST be strictly suppressed
    const azInput = root.querySelector<HTMLInputElement>('[data-hud-input="azimuth"]')!;
    azInput.focus();
    expect(document.activeElement).toBe(azInput);

    const aimBeforeFocusedKeys = { ...latestInteraction(stub).draftAim };
    for (const key of ['a', 'd', 'w', 's', 'q', 'e']) {
      azInput.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    }
    expect(latestInteraction(stub).draftAim).toEqual(aimBeforeFocusedKeys);

    // Blurring re-enables keyboard nudges
    azInput.blur();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true }));
    expect(latestInteraction(stub).draftAim.azimuthDeg).toBeCloseTo(
      aimBeforeFocusedKeys.azimuthDeg + 1,
      5,
    );
  });

  it('stores previous firing solution per Unit, supports one-click Load and Ghost arc toggle, and displays HUD Clip Risk indicator', async () => {
    const { stub, hudRoot: root } = setupApp();

    const loadBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="load-last-shot"]')!;
    const ghostBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="toggle-ghost-arc"]')!;
    const prevReadout = root.querySelector<HTMLElement>('[data-hud-prev-readout="true"]')!;
    const fireBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;

    expect(loadBtn.disabled).toBe(true);
    expect(ghostBtn.disabled).toBe(true);
    expect(prevReadout.textContent).toContain('Prev:');

    // Aim at a specific solution and fire
    const azInput = root.querySelector<HTMLInputElement>('[data-hud-input="azimuth"]')!;
    const elInput = root.querySelector<HTMLInputElement>('[data-hud-input="elevation"]')!;
    const pwInput = root.querySelector<HTMLInputElement>('[data-hud-input="power"]')!;
    azInput.value = '172.5';
    azInput.dispatchEvent(new Event('change', { bubbles: true }));
    elInput.value = '52';
    elInput.dispatchEvent(new Event('change', { bubbles: true }));
    pwInput.value = '44';
    pwInput.dispatchEvent(new Event('change', { bubbles: true }));

    fireBtn.click();
    await flushMicrotasks();
    stub.pendingTimelines.shift()!.resolve();
    await flushMicrotasks();

    // Post-fire smart default auto-enters Scoot (#37); toggle back to Aim to test Prev/Load/Clip Risk
    root.querySelector<HTMLButtonElement>('[data-hud-mode-btn="aim"]')?.click();

    // Previous solution readout is populated and Load + Ghost buttons are enabled
    expect(prevReadout.textContent).toContain('172.5');
    expect(prevReadout.textContent).toContain('52');
    expect(prevReadout.textContent).toContain('44');
    expect(loadBtn.disabled).toBe(false);
    expect(ghostBtn.disabled).toBe(false);

    // Toggle Ghost arc ON -> InteractionState exposes showGhostArc + previous trajectory points
    ghostBtn.click();
    expect(latestInteraction(stub).showGhostArc).toBe(true);
    expect(latestInteraction(stub).ghostArcPoints?.length).toBeGreaterThan(5);
    expect(ghostBtn.dataset.active).toBe('true');

    // Change aim to a self-Splash Clip Risk solution (80° elevation, 0% power -> lands ~6.8m from self)
    elInput.value = '80';
    elInput.dispatchEvent(new Event('change', { bubbles: true }));
    pwInput.value = '0';
    pwInput.dispatchEvent(new Event('change', { bubbles: true }));

    const clipBadge = root.querySelector<HTMLElement>('[data-hud-clip-risk="true"]')!;
    expect(clipBadge).not.toBeNull();
    expect(clipBadge.hidden).toBe(false);
    expect(clipBadge.textContent).toContain('Clip Risk');
    expect(clipBadge.dataset.clipReason).toBe('friendly_splash');

    // One-click Load restores the previous firing solution and clears Clip Risk
    loadBtn.click();
    expect(latestInteraction(stub).draftAim).toEqual({
      azimuthDeg: 172.5,
      elevationDeg: 52,
      powerPct: 44,
    });
    expect(clipBadge.hidden).toBe(true);
  });

  it('synchronizes the top-center camera-relative Wind compass with cameraYawRad and displays previous-turn delta after End Turn', async () => {
    const { stub, hudRoot: root } = setupApp();

    const compass = root.querySelector<HTMLElement>('[data-wind-compass="true"]')!;
    expect(compass).not.toBeNull();

    const initialWind = stub.syncCalls[stub.syncCalls.length - 1]!.view.wind;
    expect(compass.dataset.windSensitivity).toBe('1.0x');

    // Orbit camera to 90° East -> compass relative angle updates to (windHeading - 90°)
    stub.callbacks!.onCameraYawChange(Math.PI / 2);
    const arrow = compass.querySelector<HTMLElement>('[data-wind-arrow="true"]')!;
    const expectedRel = (((initialWind.headingDeg - 90) % 360) + 360) % 360;
    expect(Number(arrow.dataset.windRelativeDeg)).toBeCloseTo(expectedRel, 1);

    // End turn twice (confirm hold fire) to advance to Turn 2 and see previous-turn delta
    const endTurnBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="end-turn"]')!;
    endTurnBtn.click();
    await flushMicrotasks();
    endTurnBtn.click();
    await flushMicrotasks();
    while (stub.pendingTimelines.length > 0) {
      stub.pendingTimelines.shift()!.resolve();
      await flushMicrotasks();
    }

    const deltaEl = compass.querySelector<HTMLElement>('[data-wind-delta="true"]')!;
    expect(deltaEl.textContent).toMatch(/[+-]\d+\.\d+/);
  });
});
