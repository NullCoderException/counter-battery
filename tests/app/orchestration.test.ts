// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CameraFocusTarget,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import type { FactionView, ProjectileImpactedEvent, ResolutionTimeline } from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';

interface DeferredTimelineCall {
  readonly timeline: ResolutionTimeline;
  readonly onCue: (cue: PlaybackCue) => void;
  resolve(): void;
}

class StubDioramaRenderer implements DioramaRenderer {
  mounted = false;
  disposed = false;
  callbacks: RendererCallbacks | null = null;
  readonly syncCalls: Array<{ view: FactionView; interaction: InteractionState }> = [];
  readonly pendingTimelines: DeferredTimelineCall[] = [];
  readonly focusCalls: CameraFocusTarget[] = [];

  mount(_container: HTMLElement, initialView: FactionView, callbacks: RendererCallbacks): void {
    this.mounted = true;
    this.callbacks = callbacks;
    void initialView;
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

  dispose(): void {
    this.disposed = true;
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('App orchestration end-to-end in jsdom (real sim + real HUD + stub renderer)', () => {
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

  function setupApp(search = '?fixture=walking-skeleton'): {
    stub: StubDioramaRenderer;
    hudRoot: HTMLDivElement;
  } {
    dioramaRoot = document.createElement('div');
    hudRoot = document.createElement('div');
    document.body.append(dioramaRoot, hudRoot);
    const stub = new StubDioramaRenderer();
    app = bootstrapApp(dioramaRoot, hudRoot, {
      renderer: stub,
      search,
    });
    return { stub, hudRoot };
  }

  function setInputValue(root: HTMLElement, field: 'azimuth' | 'elevation' | 'power', value: string): void {
    const input = root.querySelector<HTMLInputElement>(`[data-hud-input="${field}"]`);
    expect(input).not.toBeNull();
    input!.value = value;
    input!.dispatchEvent(new Event('change', { bubbles: true }));
  }

  it('mounts with real MatchEngine & HUD, updates aim preview on input changes, and defers authoritative syncView until playTimeline resolves', async () => {
    const { stub, hudRoot: root } = setupApp();

    expect(stub.mounted).toBe(true);
    expect(stub.syncCalls.length).toBeGreaterThanOrEqual(1);
    expect(root.querySelector('[data-hud-status="true"]')?.textContent).toBe('Turn 1 · NORTH');

    const fireBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;
    const endTurnBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="end-turn"]')!;
    expect(fireBtn.disabled).toBe(false);
    expect(endTurnBtn.disabled).toBe(false);

    // Update Azimuth, Elevation, and Power through the real DOM HUD controls
    setInputValue(root, 'azimuth', '175');
    setInputValue(root, 'elevation', '50');
    setInputValue(root, 'power', '42');

    const latestBeforeFire = stub.syncCalls[stub.syncCalls.length - 1]!;
    expect(latestBeforeFire.interaction.draftAim).toEqual({
      azimuthDeg: 175,
      elevationDeg: 50,
      powerPct: 42,
    });
    expect(latestBeforeFire.interaction.aimPreview?.landingPoint).not.toBeNull();

    const syncCountBeforeFire = stub.syncCalls.length;

    // Click Fire: timeline plays immediately, but authoritative post-shot syncView MUST be deferred
    fireBtn.click();
    await flushMicrotasks();

    expect(stub.pendingTimelines).toHaveLength(1);
    const shotPlayback = stub.pendingTimelines[0]!;
    const impact = shotPlayback.timeline.events.find(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    );
    expect(impact).toBeDefined();
    expect(impact!.craterPatch).not.toBeNull();

    // Controls are locked during flight and authoritative syncView has NOT fired yet
    expect(fireBtn.disabled).toBe(true);
    expect(endTurnBtn.disabled).toBe(true);
    expect(stub.syncCalls.length).toBe(syncCountBeforeFire);

    // Finish timeline playback -> authoritative post-shot FactionView syncs immediately
    shotPlayback.resolve();
    await flushMicrotasks();

    expect(stub.syncCalls.length).toBe(syncCountBeforeFire + 1);
    const postShotSync = stub.syncCalls[stub.syncCalls.length - 1]!;
    expect(postShotSync.interaction.playbackPhase).toBe('idle');
    expect(postShotSync.view.friendlyUnits[0]!.fireActionSpent).toBe(true);
    expect(Math.min(...postShotSync.view.terrain.heights)).toBeLessThan(-1.5);

    // Fire remains spent on Turn 1; End Turn is now unlocked
    expect(fireBtn.disabled).toBe(true);
    expect(endTurnBtn.disabled).toBe(false);
  });

  it('ends turn manually after firing, plays AI held-fire timeline, resets for Turn 2, and guards unspent Command Pips behind a second click', async () => {
    const { stub, hudRoot: root } = setupApp();
    const fireBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;
    const endTurnBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="end-turn"]')!;

    // Fire on Turn 1 and finish flight
    fireBtn.click();
    await flushMicrotasks();
    stub.pendingTimelines.shift()!.resolve();
    await flushMicrotasks();

    // Two Command Pips are left, so the first End Turn click asks and the second ends the turn
    endTurnBtn.click();
    expect(endTurnBtn.textContent).toBe('Leave 2 ◆ unspent?');
    expect(stub.pendingTimelines).toHaveLength(0);
    endTurnBtn.click();
    await flushMicrotasks();

    expect(stub.pendingTimelines.length).toBeGreaterThanOrEqual(1);
    // Resolve any player turn_ended timeline and the AI held-fire timeline
    while (stub.pendingTimelines.length > 0) {
      const next = stub.pendingTimelines.shift()!;
      const heldFireEvent = next.timeline.events.find((e) => e.type === 'turn_held_fire');
      if (heldFireEvent && heldFireEvent.type === 'turn_held_fire') {
        next.onCue({
          type: 'turn_held_fire',
          timeSec: heldFireEvent.timeSec,
          durationSec: heldFireEvent.durationSec,
          side: heldFireEvent.side,
        });
      }
      next.resolve();
      await flushMicrotasks();
    }

    expect(root.querySelector('[data-hud-status="true"]')?.textContent).toBe('Turn 2 · NORTH');
    expect(fireBtn.disabled).toBe(false);
    expect(endTurnBtn.textContent).toBe('End Turn');

    // On Turn 2 without firing, first End Turn click flips inline to Confirm Hold Fire?
    endTurnBtn.click();
    await flushMicrotasks();
    expect(endTurnBtn.textContent).toBe('Confirm Hold Fire?');
    expect(root.querySelector('[data-hud-status="true"]')?.textContent).toBe('Turn 2 · NORTH');

    // Second click confirms and advances to Turn 3
    endTurnBtn.click();
    await flushMicrotasks();
    while (stub.pendingTimelines.length > 0) {
      stub.pendingTimelines.shift()!.resolve();
      await flushMicrotasks();
    }
    expect(root.querySelector('[data-hud-status="true"]')?.textContent).toBe('Turn 3 · NORTH');
  });

  it('wraps azimuth across 0°/360° and clamps elevation/power via HUD steppers and supports ?fixture=walking-skeleton-crater', async () => {
    const { stub, hudRoot: root } = setupApp('?fixture=walking-skeleton');

    setInputValue(root, 'azimuth', '0');
    const azDec = root.querySelector<HTMLButtonElement>('[data-hud-step="azimuth-dec"]')!;
    azDec.click();
    expect(stub.syncCalls[stub.syncCalls.length - 1]!.interaction.draftAim.azimuthDeg).toBe(359);

    setInputValue(root, 'elevation', '80');
    const elInc = root.querySelector<HTMLButtonElement>('[data-hud-step="elevation-inc"]')!;
    elInc.click();
    expect(stub.syncCalls[stub.syncCalls.length - 1]!.interaction.draftAim.elevationDeg).toBe(80);

    // Tear down and test ?fixture=walking-skeleton-crater auto-fire route
    app?.dispose();
    dioramaRoot?.remove();
    hudRoot?.remove();

    const craterFixture = setupApp('?fixture=walking-skeleton-crater');
    await flushMicrotasks();
    expect(app?.fixtureName).toBe('walking-skeleton-crater');
    expect(craterFixture.stub.pendingTimelines).toHaveLength(1);
    craterFixture.stub.pendingTimelines.shift()!.resolve();
    await flushMicrotasks();

    const postSync = craterFixture.stub.syncCalls[craterFixture.stub.syncCalls.length - 1]!;
    expect(Math.min(...postSync.view.terrain.heights)).toBeLessThan(-1.5);
  });
});
