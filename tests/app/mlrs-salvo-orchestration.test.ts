// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CameraFocusTarget,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import {
  UNIT_PROFILES,
  type FactionView,
  type ResolutionTimeline,
  type VisibleProjectileLaunchedEvent,
} from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';

interface DeferredTimelineCall {
  readonly timeline: ResolutionTimeline;
  readonly onCue: (cue: PlaybackCue) => void;
  resolve(): void;
}

class StubDioramaRenderer implements DioramaRenderer {
  readonly syncCalls: Array<{ view: FactionView; interaction: InteractionState }> = [];
  readonly pendingTimelines: DeferredTimelineCall[] = [];
  cancelCinematicCalls = 0;
  callbacks: RendererCallbacks | null = null;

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

  cancelCinematic(): void {
    this.cancelCinematicCalls += 1;
  }

  dispose(): void {}
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('MLRS Salvo, Manual Reload HUD, bottom-dock collapse, and cinematic override (#36)', () => {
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
      search: '?fixture=two-unit-battery',
    });
    return { stub, hudRoot };
  }

  it('collapses bottom docks to the Drag or [Esc] to free camera pill during MLRS Salvo flight, routes Esc/Space override, then swaps Fire for a 1 ◆ Reload until the rack is full again', async () => {
    const { stub, hudRoot: root } = setupApp();

    const mlrsCard = root.querySelector<HTMLButtonElement>('[data-unit-card="north-mlrs"]')!;
    const howitzerCard = root.querySelector<HTMLButtonElement>('[data-unit-card="north-howitzer"]')!;
    const fireBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;
    const endTurnBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="end-turn"]')!;
    const bottomRow = root.querySelector<HTMLElement>('[data-hud-bottom="true"]')!;
    const playbackPill = root.querySelector<HTMLElement>('[data-hud-playback-pill="true"]')!;

    // Select MLRS -> aim preview includes predicted Salvo dispersion radius
    mlrsCard.click();
    const mlrsSync = stub.syncCalls[stub.syncCalls.length - 1]!;
    expect(mlrsSync.interaction.selectedUnitId).toBe('north-mlrs');
    expect(mlrsSync.interaction.aimPreview?.salvoDispersionRadiusMeters).toBeGreaterThan(2);
    expect(bottomRow.dataset.playbackActive).toBe('false');
    expect(playbackPill.hidden).toBe(true);

    // Fire MLRS -> 6-rocket Salvo timeline starts, bottom docks collapse leaving the exact pill
    fireBtn.click();
    await flushMicrotasks();

    expect(stub.pendingTimelines).toHaveLength(1);
    const salvoTimeline = stub.pendingTimelines[0]!.timeline;
    const launches = salvoTimeline.events.filter(
      (e): e is VisibleProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'visible',
    );
    expect(launches).toHaveLength(6);
    expect(launches.every((l) => l.ordnanceType === 'mlrs_rocket')).toBe(true);

    expect(bottomRow.dataset.playbackActive).toBe('true');
    expect(playbackPill.hidden).toBe(false);
    expect(playbackPill.textContent).toBe('Drag or [Esc] to free camera');

    // Esc and Space both invoke renderer.cancelCinematic() during outgoing_flight
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(stub.cancelCinematicCalls).toBe(1);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(stub.cancelCinematicCalls).toBe(2);

    // Finish Turn 1 Salvo playback -> docks restore, MLRS card says it needs a Reload
    stub.pendingTimelines.shift()!.resolve();
    await flushMicrotasks();

    expect(bottomRow.dataset.playbackActive).toBe('false');
    expect(playbackPill.hidden).toBe(true);
    expect(mlrsCard.textContent).toContain('Needs Reload · 1 ◆');

    // Post-fire Scoot the empty MLRS (nearly its full Movement Budget, away from the AI) past its
    // lock-reset ring so the AI's counter-battery reply misses and the MLRS survives to Turn 3
    // (it stays the selected Unit)
    const scootSync = stub.syncCalls[stub.syncCalls.length - 1]!;
    expect(scootSync.interaction.mode).toBe('scoot');
    const mlrsUnit = scootSync.view.friendlyUnits.find((u) => u.id === 'north-mlrs')!;
    stub.callbacks!.onTerrainClick(
      {
        x: mlrsUnit.position.x,
        y: 0,
        z: mlrsUnit.position.z - (UNIT_PROFILES.mlrs.movementBudgetMeters - 1),
      },
      { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false },
    );
    await flushMicrotasks();
    expect(stub.pendingTimelines).toHaveLength(1);
    stub.pendingTimelines.shift()!.resolve();
    await flushMicrotasks();
    expect(
      stub.syncCalls[stub.syncCalls.length - 1]!.view.friendlyUnits.find((u) => u.id === 'north-mlrs')!
        .lockResetCleared,
    ).toBe(true);
    expect(mlrsCard.textContent).toContain('Needs Reload · 1 ◆');

    // End Turn 1 + AI Turn 1 -> the rack is still empty on Turn 2, and Reload stands in for Fire
    endTurnBtn.click();
    await flushMicrotasks();
    while (stub.pendingTimelines.length > 0) {
      stub.pendingTimelines.shift()!.resolve();
      await flushMicrotasks();
    }

    const reloadBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="reload"]')!;
    const fireStatus = root.querySelector('[data-hud-fire-status="true"]')!;
    const pipMeter = root.querySelector<HTMLElement>('[data-hud-command-pips]')!;
    expect(root.querySelector('[data-hud-status="true"]')?.textContent).toBe('Turn 2 · NORTH');
    expect(mlrsCard.textContent).toContain('Needs Reload · 1 ◆');
    expect(fireStatus.textContent).toBe('RACK EMPTY');
    expect(fireBtn.hidden).toBe(true);
    expect(reloadBtn.hidden).toBe(false);
    expect(reloadBtn.disabled).toBe(false);
    expect(reloadBtn.textContent).toBe('Reload + Scoot · 1 ◆');

    // The Howitzer never needs a Reload, so its Fire button stays
    howitzerCard.click();
    expect(fireBtn.hidden).toBe(false);
    expect(reloadBtn.hidden).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true }));
    expect(pipMeter.dataset.pipsLeft).toBe('3');

    // Reload + Fire: R spends one Command Pip and brings a Movement Budget, the Salvo spends the other two
    mlrsCard.click();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true, cancelable: true }));
    await flushMicrotasks();
    expect(pipMeter.dataset.pipsLeft).toBe('2');
    expect(mlrsCard.textContent).not.toContain('Needs Reload');
    expect(mlrsCard.textContent).toContain('28 m free');
    expect(fireStatus.textContent).toBe('READY');
    expect(reloadBtn.hidden).toBe(true);
    expect(fireBtn.disabled).toBe(false);
    fireBtn.click();
    await flushMicrotasks();
    stub.pendingTimelines.shift()!.resolve();
    await flushMicrotasks();
    expect(pipMeter.dataset.pipsLeft).toBe('0');
    expect(mlrsCard.textContent).toContain('Needs Reload · 1 ◆');
    expect(reloadBtn.disabled).toBe(true);
    expect(reloadBtn.textContent).toBe('Reload · 1 ◆');
    // The budget is still there to get clear with.
    expect(mlrsCard.textContent).toContain('28 m free');
  });
});
