// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CameraFocusTarget,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import type {
  AiCommander,
  FactionView,
  MatchEngine,
  ResolutionTimeline,
} from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';
import { createMatch } from '../../src/sim';

/** Stub renderer whose playTimeline rejects (or throws synchronously) on demand. */
class FailingPlaybackRenderer implements DioramaRenderer {
  callbacks: RendererCallbacks | null = null;
  readonly syncCalls: Array<{ view: FactionView; interaction: InteractionState }> = [];
  readonly played: ResolutionTimeline[] = [];
  failure: 'reject' | 'throw' | 'none' = 'reject';

  mount(_container: HTMLElement, _initialView: FactionView, callbacks: RendererCallbacks): void {
    this.callbacks = callbacks;
  }

  syncView(view: FactionView, interactionState: InteractionState): void {
    this.syncCalls.push({ view, interaction: interactionState });
  }

  playTimeline(timeline: ResolutionTimeline, _onCue: (cue: PlaybackCue) => void): Promise<void> {
    this.played.push(timeline);
    if (this.failure === 'throw') throw new Error('renderer exploded synchronously');
    if (this.failure === 'reject') return Promise.reject(new Error('renderer playback failed'));
    return Promise.resolve();
  }

  focusCamera(_target: CameraFocusTarget): void {}
  cancelCinematic(): void {}
  dispose(): void {}

  get last(): { view: FactionView; interaction: InteractionState } {
    return this.syncCalls[this.syncCalls.length - 1]!;
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

const NO_MODS = { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false } as const;

describe('Playback failures never lock the game (#55)', () => {
  let app: AppShellHandle | null = null;
  let roots: HTMLElement[] = [];

  afterEach(() => {
    app?.dispose();
    app = null;
    for (const r of roots) r.remove();
    roots = [];
    vi.restoreAllMocks();
  });

  function setup(
    engine?: MatchEngine,
    aiCommander?: AiCommander,
  ): { stub: FailingPlaybackRenderer; hud: HTMLElement } {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const dioramaRoot = document.createElement('div');
    const hudRoot = document.createElement('div');
    document.body.append(dioramaRoot, hudRoot);
    roots = [dioramaRoot, hudRoot];
    const stub = new FailingPlaybackRenderer();
    app = bootstrapApp(dioramaRoot, hudRoot, {
      renderer: stub,
      search: '?fixture=two-unit-battery',
      ...(engine ? { engine } : {}),
      ...(aiCommander ? { aiCommander } : {}),
    });
    return { stub, hud: hudRoot };
  }

  const fireBtn = (hud: HTMLElement) => hud.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;
  const endTurnBtn = (hud: HTMLElement) =>
    hud.querySelector<HTMLButtonElement>('[data-hud-action="end-turn"]')!;

  it.each(['reject', 'throw'] as const)(
    'runFire: a %s from playTimeline returns to idle with the post-shot view synced',
    async (failure) => {
      const { stub, hud } = setup();
      stub.failure = failure;

      fireBtn(hud).click();
      await settle();

      expect(stub.played).toHaveLength(1);
      expect(stub.last.interaction.playbackPhase).toBe('idle');
      const howitzer = stub.last.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
      expect(howitzer.fireActionSpent).toBe(true);
      // Still interactive: End Turn goes through and the AI turn resolves.
      expect(endTurnBtn(hud).disabled).toBe(false);
      endTurnBtn(hud).click(); // Leave 1 ◆ unspent?
      endTurnBtn(hud).click();
      await settle();
      expect(stub.last.interaction.playbackPhase).toBe('idle');
      expect(stub.last.view.activeSide).toBe('north');
      expect(stub.last.view.turnNumber).toBe(2);
    },
  );

  it('runMove: a rejected move playback clears the move lock so input works again', async () => {
    const { stub, hud } = setup();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true }));
    expect(stub.last.interaction.mode).toBe('scoot');
    const unit = stub.last.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;

    stub.callbacks!.onTerrainClick({ x: unit.position.x + 10, y: 0, z: unit.position.z }, NO_MODS);
    await settle();

    expect(stub.played).toHaveLength(1);
    const moved = stub.last.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    expect(moved.position.x).toBeCloseTo(unit.position.x + 10, 3);
    expect(stub.last.interaction.playbackPhase).toBe('idle');

    // M is ignored while a move animation is "in flight"; it works, so the lock was released.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true }));
    expect(stub.last.interaction.mode).toBe('aim');
    fireBtn(hud).click();
    await settle();
    expect(stub.played).toHaveLength(2);
    expect(stub.last.interaction.playbackPhase).toBe('idle');
  });

  it('runEndTurn: rejected end-turn and AI playback still hand Turn 2 back to the player', async () => {
    const { stub, hud } = setup();
    // Unused Fire Action -> first click asks for hold-fire confirmation, second confirms.
    endTurnBtn(hud).click();
    endTurnBtn(hud).click();
    await settle();

    expect(stub.played.length).toBeGreaterThanOrEqual(1);
    expect(stub.last.interaction.playbackPhase).toBe('idle');
    expect(stub.last.view.activeSide).toBe('north');
    expect(stub.last.view.turnNumber).toBe(2);
    expect(fireBtn(hud).disabled).toBe(false);
  });

  it('runEndTurn: an exception from aiCommander.playTurn still restores an idle, synced state', async () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const failingAi: AiCommander = {
      side: 'south',
      difficulty: 'standard',
      playTurn: () => {
        throw new Error('ai planner crashed');
      },
      exportSnapshot: () => {
        throw new Error('not used');
      },
    };
    const { stub, hud } = setup(engine, failingAi);
    stub.failure = 'none';
    const syncsBefore = stub.syncCalls.length;

    endTurnBtn(hud).click();
    endTurnBtn(hud).click();
    await settle();

    expect(stub.syncCalls.length).toBeGreaterThan(syncsBefore);
    expect(stub.last.interaction.playbackPhase).toBe('idle');
  });
});

describe('Scoot hover and aim nudges take the renderer cheap path (#55)', () => {
  it('re-syncs with the identical FactionView object, so the renderer skips terrain/intel resync', () => {
    const dioramaRoot = document.createElement('div');
    const hudRoot = document.createElement('div');
    document.body.append(dioramaRoot, hudRoot);
    const stub = new FailingPlaybackRenderer();
    const app = bootstrapApp(dioramaRoot, hudRoot, { renderer: stub, search: '?fixture=two-unit-battery' });
    try {
      const mountedView = stub.last.view;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true }));
      const unit = mountedView.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
      const before = stub.syncCalls.length;
      for (let i = 0; i < 25; i += 1) {
        stub.callbacks!.onTerrainHover({ x: unit.position.x + (i % 12), y: 0, z: unit.position.z + 2 });
      }
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true }));
      for (let i = 0; i < 10; i += 1) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: i % 2 ? 'a' : 'w', bubbles: true }));
      }
      const later = stub.syncCalls.slice(before);
      expect(later.length).toBeGreaterThanOrEqual(25);
      expect(later.some((c) => c.interaction.hoveredScootPath?.valid)).toBe(true);
      for (const call of later) expect(call.view).toBe(mountedView);
    } finally {
      app.dispose();
      dioramaRoot.remove();
      hudRoot.remove();
    }
  });
});
