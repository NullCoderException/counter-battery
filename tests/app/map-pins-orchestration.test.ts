// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CameraFocusTarget,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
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

  focusCamera(_target: CameraFocusTarget): void {}
  cancelCinematic(): void {}
  dispose(): void {}

  get latest(): { view: FactionView; interaction: InteractionState } {
    return this.syncCalls[this.syncCalls.length - 1]!;
  }
}

const NO_MODS = { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false } as const;

describe('Player-placed map pins orchestration (#80)', () => {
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

  function setupApp(search = '?fixture=counter-battery-radar'): {
    stub: StubDioramaRenderer;
    hudRoot: HTMLDivElement;
  } {
    dioramaRoot = document.createElement('div');
    hudRoot = document.createElement('div');
    document.body.append(dioramaRoot, hudRoot);
    const stub = new StubDioramaRenderer();
    app = bootstrapApp(dioramaRoot, hudRoot, { renderer: stub, search });
    return { stub, hudRoot };
  }

  it('toggles Pin mode with P (suppressed in inputs) and places a turn-tagged pin without altering aim or scoot', () => {
    const { stub, hudRoot: root } = setupApp();

    // P is suppressed while a numeric HUD input is focused.
    const azInput = root.querySelector<HTMLInputElement>('[data-hud-input="azimuth"]')!;
    azInput.focus();
    azInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }));
    expect(stub.latest.interaction.mode).toBe('aim');
    azInput.blur();

    const aimBefore = { ...stub.latest.interaction.draftAim };

    // Pressing P enters Pin mode.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }));
    expect(stub.latest.interaction.mode).toBe('pin');

    // Clicking terrain in Pin mode places a chalk pin tagged with the current turn,
    // without disturbing draftAim or triggering a Scoot move timeline.
    stub.callbacks!.onTerrainClick({ x: 12, y: 6, z: 48 }, NO_MODS);
    expect(stub.latest.interaction.draftAim).toEqual(aimBefore);
    expect(stub.pendingTimelines).toHaveLength(0);
    expect(stub.latest.interaction.mapPins).toHaveLength(1);
    expect(stub.latest.interaction.mapPins![0]).toMatchObject({
      position: { x: 12, z: 48 },
      turnPlaced: stub.latest.view.turnNumber,
    });

    // Pressing P again exits Pin mode back to Aim.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }));
    expect(stub.latest.interaction.mode).toBe('aim');
  });

  it('removes an existing pin when clicked and caps pins at 12', () => {
    const { stub, hudRoot: root } = setupApp();

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }));

    // Place 12 distinct pins across the map.
    for (let i = 0; i < 12; i += 1) {
      stub.callbacks!.onTerrainClick({ x: -80 + i * 14, y: 0, z: 30 }, NO_MODS);
    }
    expect(stub.latest.interaction.mapPins).toHaveLength(12);

    // 13th click at a new position does not exceed 12 pins and warns via toast.
    stub.callbacks!.onTerrainClick({ x: 0, y: 0, z: -20 }, NO_MODS);
    expect(stub.latest.interaction.mapPins).toHaveLength(12);
    expect(root.textContent).toContain('12');

    // Clicking on (or near) an existing pin removes it even when at the cap.
    const targetPin = stub.latest.interaction.mapPins![3]!;
    stub.callbacks!.onTerrainClick(
      { x: targetPin.position.x + 1.5, y: 0, z: targetPin.position.z - 1.5 },
      NO_MODS,
    );
    expect(stub.latest.interaction.mapPins).toHaveLength(11);
    expect(stub.latest.interaction.mapPins!.some((p) => p.id === targetPin.id)).toBe(false);

    // Now a 12th pin can be placed again.
    stub.callbacks!.onTerrainClick({ x: 0, y: 0, z: -20 }, NO_MODS);
    expect(stub.latest.interaction.mapPins).toHaveLength(12);
  });

  it('activates Pin mode from the HUD button, clears all pins via Clear All, and resets pins on New Match', () => {
    const { stub, hudRoot: root } = setupApp();

    const pinBtn = root.querySelector<HTMLButtonElement>('[data-hud-mode-btn="pin"]')!;
    const clearBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="clear-pins"]')!;
    const pinPanel = root.querySelector<HTMLElement>('[data-hud-pin-panel="true"]')!;
    const pinCount = root.querySelector<HTMLElement>('[data-hud-pin-count="true"]')!;

    expect(pinBtn).not.toBeNull();
    expect(clearBtn).not.toBeNull();
    expect(pinPanel.hidden).toBe(true);
    expect(clearBtn.disabled).toBe(true);

    // Click HUD Pin button -> enters Pin mode and reveals pin panel.
    pinBtn.click();
    expect(stub.latest.interaction.mode).toBe('pin');
    expect(pinBtn.dataset.active).toBe('true');
    expect(pinPanel.hidden).toBe(false);
    expect(pinCount.textContent).toContain('0 / 12');

    // Place two pins -> counter updates and Clear All enables.
    stub.callbacks!.onTerrainClick({ x: -10, y: 0, z: 40 }, NO_MODS);
    stub.callbacks!.onTerrainClick({ x: 18, y: 0, z: 52 }, NO_MODS);
    expect(stub.latest.interaction.mapPins).toHaveLength(2);
    expect(pinCount.textContent).toContain('2 / 12');
    expect(clearBtn.disabled).toBe(false);

    // Clear All removes every pin.
    clearBtn.click();
    expect(stub.latest.interaction.mapPins).toEqual([]);
    expect(pinCount.textContent).toContain('0 / 12');
    expect(clearBtn.disabled).toBe(true);

    // Place a pin, then start a New Match -> pins reset cleanly.
    stub.callbacks!.onTerrainClick({ x: 5, y: 0, z: 60 }, NO_MODS);
    expect(stub.latest.interaction.mapPins).toHaveLength(1);

    root.querySelector<HTMLButtonElement>('[data-hud-action="open-match-start"]')!.click();
    const seedInput = root.querySelector<HTMLInputElement>('[data-match-start-seed]')!;
    seedInput.value = '9001';
    root.querySelector<HTMLButtonElement>('[data-hud-action="start-match"]')!.click();

    expect(stub.latest.interaction.mapPins).toEqual([]);
    expect(stub.latest.interaction.mode).toBe('aim');
  });

  it('lists P in the hotkey overlay and preserves pins with their placement turn across turns', async () => {
    const { stub, hudRoot: root } = setupApp('?fixture=two-unit-battery');

    // Open hotkey overlay and verify P is documented.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true, cancelable: true }));
    const overlay = root.querySelector<HTMLElement>('[data-hotkey-overlay="true"]')!;
    expect(overlay.hidden).toBe(false);
    const keyCells = Array.from(overlay.querySelectorAll('dt')).map((el) => el.textContent?.trim());
    expect(keyCells).toContain('P');
    expect(overlay.textContent).toMatch(/pin/i);

    // Close overlay, place a pin on Turn 1.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }));
    stub.callbacks!.onTerrainClick({ x: 8, y: 0, z: 54 }, NO_MODS);
    expect(stub.latest.interaction.mapPins).toHaveLength(1);
    expect(stub.latest.interaction.mapPins![0]!.turnPlaced).toBe(1);

    // Advance turn (hold fire requires two clicks on End Turn).
    const endTurnBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="end-turn"]')!;
    endTurnBtn.click();
    endTurnBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    while (stub.pendingTimelines.length > 0) {
      stub.pendingTimelines.shift()!.resolve();
      await Promise.resolve();
      await Promise.resolve();
    }

    expect(stub.latest.view.turnNumber).toBe(2);
    expect(stub.latest.interaction.mapPins).toHaveLength(1);
    expect(stub.latest.interaction.mapPins![0]!.turnPlaced).toBe(1);

    // Switch to Pin mode on Turn 2 and add a second pin tagged with Turn 2.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true, cancelable: true }));
    stub.callbacks!.onTerrainClick({ x: -12, y: 0, z: 62 }, NO_MODS);
    expect(stub.latest.interaction.mapPins).toHaveLength(2);
    expect(stub.latest.interaction.mapPins![1]!.turnPlaced).toBe(2);
  });
});
