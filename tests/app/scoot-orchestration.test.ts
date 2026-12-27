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
  BATTLEFIELD_CONFIG,
  UNIT_PROFILES,
  type FactionView,
  type MatchConfig,
  type ResolutionTimeline,
  type UnitMovedEvent,
} from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';
import { createMatch } from '../../src/sim';
import { mountHud } from '../../src/ui';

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
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function drainTimelines(stub: StubDioramaRenderer): Promise<void> {
  await flushMicrotasks();
  while (stub.pendingTimelines.length > 0) {
    stub.pendingTimelines.shift()!.resolve();
    await flushMicrotasks();
  }
}

describe('Shoot-and-Scoot HUD controls, M hotkey, live hover path, and smart mode defaults (#37)', () => {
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

  function setupApp(
    search = '?fixture=two-unit-battery',
    matchConfig?: MatchConfig,
  ): { stub: StubDioramaRenderer; hudRoot: HTMLDivElement } {
    dioramaRoot = document.createElement('div');
    hudRoot = document.createElement('div');
    document.body.append(dioramaRoot, hudRoot);
    const stub = new StubDioramaRenderer();
    app = bootstrapApp(dioramaRoot, hudRoot, {
      renderer: stub,
      search,
      matchConfig,
    });
    return { stub, hudRoot };
  }

  it('toggles Aim/Scoot via M key (suppressed in inputs) and HUD buttons, caches ScootField, previews hover path, and splits pre/post-fire Scoot moves', async () => {
    const { stub, hudRoot: root } = setupApp();

    const aimBtn = root.querySelector<HTMLButtonElement>('[data-hud-mode-btn="aim"]')!;
    const scootBtn = root.querySelector<HTMLButtonElement>('[data-hud-mode-btn="scoot"]')!;
    const fireBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;

    expect(aimBtn).not.toBeNull();
    expect(scootBtn).not.toBeNull();
    expect(aimBtn.dataset.active).toBe('true');
    expect(scootBtn.dataset.active).toBe('false');
    expect(scootBtn.disabled).toBe(false);

    // M key suppressed when numeric input is focused
    const azInput = root.querySelector<HTMLInputElement>('[data-hud-input="azimuth"]')!;
    azInput.focus();
    azInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true }));
    expect(stub.syncCalls[stub.syncCalls.length - 1]!.interaction.mode).toBe('aim');
    azInput.blur();

    // Press M -> enters Scoot mode and computes/caches ScootField
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true }));
    const scootEnterSync = stub.syncCalls[stub.syncCalls.length - 1]!;
    expect(scootEnterSync.interaction.mode).toBe('scoot');
    expect(scootEnterSync.interaction.scootField).not.toBeNull();
    expect(scootBtn.dataset.active).toBe('true');
    const howBudget = UNIT_PROFILES.howitzer.movementBudgetMeters;
    const move1Dist = 6;
    const leftAfterMove1 = howBudget - move1Dist;
    expect(root.querySelector('[data-hud-scoot-budget="true"]')?.textContent).toContain(
      `0 m free · +${howBudget} m for 1 ◆`,
    );

    const unit = scootEnterSync.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    const dest1 = { x: unit.position.x + move1Dist, y: 0, z: unit.position.z };

    // Hover in Scoot mode -> samples O(path-length) path and updates HUD readout
    stub.callbacks!.onTerrainHover(dest1);
    const hoverSync = stub.syncCalls[stub.syncCalls.length - 1]!;
    expect(hoverSync.interaction.hoveredScootPath?.valid).toBe(true);
    expect(hoverSync.interaction.hoveredScootPath?.costMeters).toBeCloseTo(move1Dist, 1);
    expect(root.querySelector('[data-hud-scoot-hover="true"]')?.textContent).toContain(
      `${leftAfterMove1} m left`,
    );
    expect(root.querySelector('[data-hud-scoot-hover="true"]')?.textContent).toContain('1 ◆');

    // Click terrain in Scoot mode -> dispatches authoritative move, plays timeline, defers syncView
    const syncsBeforeMove = stub.syncCalls.length;
    stub.callbacks!.onTerrainClick(dest1, {
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
    });
    await flushMicrotasks();

    expect(stub.pendingTimelines).toHaveLength(1);
    const moveEvt = stub.pendingTimelines[0]!.timeline.events.find(
      (e): e is UnitMovedEvent => e.type === 'unit_moved',
    );
    expect(moveEvt).toBeDefined();
    expect(moveEvt!.unitId).toBe('north-howitzer');
    expect(stub.syncCalls.length).toBe(syncsBeforeMove); // ADR-0003 deferred syncView!

    await drainTimelines(stub);

    const postMove1 = stub.syncCalls[stub.syncCalls.length - 1]!;
    const movedHow = postMove1.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    expect(movedHow.position.x).toBeCloseTo(dest1.x, 3);
    expect(movedHow.remainingBudgetMeters).toBeCloseTo(leftAfterMove1, 1);
    expect(postMove1.view.remainingCommandPips).toBe(2);
    expect(root.querySelector('[data-hud-scoot-budget="true"]')?.textContent).toContain(
      `${leftAfterMove1} m free · +${howBudget} m for 1 ◆`,
    );

    // Toggle back to Aim via HUD button and Fire -> post-fire smart default auto-enters Scoot!
    aimBtn.click();
    expect(stub.syncCalls[stub.syncCalls.length - 1]!.interaction.mode).toBe('aim');

    fireBtn.click();
    await drainTimelines(stub);

    const postFireSync = stub.syncCalls[stub.syncCalls.length - 1]!;
    expect(postFireSync.interaction.mode).toBe('scoot');
    expect(postFireSync.interaction.scootField).not.toBeNull();
    expect(postFireSync.interaction.scootField?.remainingBudgetMeters).toBeCloseTo(leftAfterMove1, 1);
    expect(scootBtn.dataset.active).toBe('true');

    // Post-fire Scoot spending the remaining budget -> reaches 0 m budget
    const dest2 = { x: dest1.x + leftAfterMove1, y: 0, z: dest1.z };
    stub.callbacks!.onTerrainClick(dest2, {
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
    });
    await drainTimelines(stub);

    const depletedSync = stub.syncCalls[stub.syncCalls.length - 1]!;
    const depletedHow = depletedSync.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    expect(depletedHow.remainingBudgetMeters).toBeCloseTo(0, 1);
    expect(depletedHow.isPinned).toBe(false);
    // The third Command Pip could still buy another Scoot.
    expect(scootBtn.disabled).toBe(false);
  });

  it('keeps an empty MLRS in Aim while Reload + Fire still fits in the turn, and enters Scoot once it does not', async () => {
    // A seed whose AI leaves the player's MLRS alive after Turn 1
    const { stub, hudRoot: root } = setupApp('?fixture=two-unit-battery', { seed: 3, flatTerrain: true });

    const mlrsCard = root.querySelector<HTMLButtonElement>('[data-unit-card="north-mlrs"]')!;
    const howitzerCard = root.querySelector<HTMLButtonElement>('[data-unit-card="north-howitzer"]')!;
    const fireBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;
    const endTurnBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="end-turn"]')!;

    // Turn 1: select MLRS and fire -> post-fire auto-enters Scoot (full MLRS budget remaining)
    mlrsCard.click();
    expect(stub.syncCalls[stub.syncCalls.length - 1]!.interaction.mode).toBe('aim');
    fireBtn.click();
    await drainTimelines(stub);
    expect(stub.syncCalls[stub.syncCalls.length - 1]!.interaction.mode).toBe('scoot');

    // End Turn 1 + AI Turn 1 -> Turn 2 begins with MLRS selected, its rack empty and three Command Pips -> Aim, next to Reload
    endTurnBtn.click(); // Leave 1 ◆ unspent?
    endTurnBtn.click();
    await drainTimelines(stub);

    const turn2StartSync = stub.syncCalls[stub.syncCalls.length - 1]!;
    expect(turn2StartSync.interaction.selectedUnitId).toBe('north-mlrs');
    expect(turn2StartSync.interaction.mode).toBe('aim');

    // Select the Howitzer (ready to fire) -> Aim mode; firing it leaves two Command Pips
    howitzerCard.click();
    expect(stub.syncCalls[stub.syncCalls.length - 1]!.interaction.mode).toBe('aim');
    fireBtn.click();
    await drainTimelines(stub);

    // Select the MLRS again: it cannot reload and fire with two Pips -> auto-enters Scoot mode!
    mlrsCard.click();
    const previewEmptySync = stub.syncCalls[stub.syncCalls.length - 1]!;
    expect(previewEmptySync.interaction.mode).toBe('scoot');
    expect(previewEmptySync.interaction.scootField?.unitId).toBe('north-mlrs');
    const mlrsBudget = UNIT_PROFILES.mlrs.movementBudgetMeters;
    expect(root.querySelector('[data-hud-scoot-budget="true"]')?.textContent).toContain(
      `0 m free · +${mlrsBudget} m for 1 ◆`,
    );
  });

  it('does not auto-enter Scoot after firing once the last Command Pip is spent', async () => {
    const { stub, hudRoot: root } = setupApp();

    const scootBtn = root.querySelector<HTMLButtonElement>('[data-hud-mode-btn="scoot"]')!;
    const aimBtn = root.querySelector<HTMLButtonElement>('[data-hud-mode-btn="aim"]')!;
    const fireBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;

    // Spend the full Howitzer budget pre-fire, out and back
    for (const direction of [1, -1]) {
      scootBtn.click();
      const { position } = stub.syncCalls[stub.syncCalls.length - 1]!.view.friendlyUnits.find(
        (u) => u.id === 'north-howitzer',
      )!;
      stub.callbacks!.onTerrainClick(
        {
          x: position.x + direction * UNIT_PROFILES.howitzer.movementBudgetMeters,
          y: 0,
          z: position.z,
        },
        { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false },
      );
      await drainTimelines(stub);
    }

    // Budget is now 0 m -> auto-returns to Aim so player can immediately fire. The last Command Pip
    // could still buy a third Scoot.
    expect(stub.syncCalls[stub.syncCalls.length - 1]!.interaction.mode).toBe('aim');
    expect(aimBtn.dataset.active).toBe('true');
    expect(scootBtn.disabled).toBe(false);

    // Fire with the last Pip and 0 m left -> stays in Aim mode (does NOT auto-enter Scoot)
    fireBtn.click();
    await drainTimelines(stub);
    expect(stub.syncCalls[stub.syncCalls.length - 1]!.interaction.mode).toBe('aim');
    expect(scootBtn.disabled).toBe(true);
  });

  it('renders Pinned · >32° card pill and disables Scoot while keeping Aim & Fire active on a Pinned Unit', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const modeCalls: string[] = [];
    const fireCalls: number[] = [];

    const hud = mountHud(container, {
      onSelectUnit: () => {},
      onSetMode: (m) => modeCalls.push(m),
      onChangeAim: () => {},
      onSelectArcPreset: () => {},
      onLoadLastShot: () => {},
      onToggleGhostArc: () => {},
      onFire: () => fireCalls.push(1),
      onReload: () => fireCalls.push(1),
      onOverclock: () => fireCalls.push(1),
      onEndTurn: () => {},
      onFocusBookmark: () => {},
      onFocusIntel: () => {},
      onNewMatch: () => {},
      onToggleInspect: () => {},
    });

    const baseView = createMatch({ seed: 37, flatTerrain: true }).getFactionView('north');
    const pinnedUnits = baseView.friendlyUnits.map((u) =>
      u.id === 'north-howitzer'
        ? { ...u, isPinned: true, remainingBudgetMeters: UNIT_PROFILES.howitzer.movementBudgetMeters }
        : u,
    );

    hud.update({
      turnNumber: 1,
      viewerSide: 'north',
      activeSide: 'north',
      playbackPhase: 'idle',
      difficulty: 'standard',
      wind: baseView.wind,
      previousWind: null,
      cameraYawRad: 0,
      activeBookmark: 'valley',
      friendlyUnits: pinnedUnits,
      opposingUnits: baseView.opposingUnits,
      intel: baseView.intel,
      selectedUnitId: 'north-howitzer',
      commandPipsPerTurn: 3,
      remainingCommandPips: 3,
      firePipCost: 1,
      mode: 'aim',
      draftAim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
      arcPreset: 'standard',
      clipRisk: null,
      canFire: true,
      canScoot: false,
      canReload: false,
      canOverclock: false,
      radarStatus: null,
      hasUnspentCommandPips: true,
      confirmingEndTurn: false,
      lastShotAim: null,
      showGhostArc: false,
      hoveredScootPath: null,
      hotkeyOverlayOpen: false,
      matchStartOpen: false,
      matchOutcome: null,
      inspectingBattlefield: false,
      statusPillText: null,
    });

    const pinnedPill = container.querySelector('[data-unit-pinned="north-howitzer"]');
    expect(pinnedPill?.textContent).toBe('Pinned · >32°');

    const scootBtn = container.querySelector<HTMLButtonElement>('[data-hud-mode-btn="scoot"]')!;
    const fireBtn = container.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;
    expect(scootBtn.disabled).toBe(true);
    expect(fireBtn.disabled).toBe(false);

    fireBtn.click();
    expect(fireCalls).toHaveLength(1);
    expect(modeCalls).toEqual([]);

    hud.dispose();
    container.remove();
    expect(BATTLEFIELD_CONFIG.maxTraversableSlopeDeg).toBe(32);
  });

  it('guards End Turn when a Unit has unspent free Scoot with !lockResetCleared, then emphasizes End Turn once cleared', async () => {
    const { stub, hudRoot: root } = setupApp('?fixture=two-unit-battery', { seed: 3, flatTerrain: true });
    const mlrsCard = root.querySelector<HTMLButtonElement>('[data-unit-card="north-mlrs"]')!;
    const fireBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;
    const reloadBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="reload"]')!;
    const endTurnBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="end-turn"]')!;

    // Turn 1: fire MLRS to empty its rack, then advance to Turn 2.
    mlrsCard.click();
    fireBtn.click();
    await drainTimelines(stub);
    endTurnBtn.click(); // Leave 1 ◆ unspent?
    endTurnBtn.click();
    await drainTimelines(stub);

    // Turn 2: Reload + Scoot (1 ◆ -> 2 left, grants full free Movement Budget) then Fire Salvo (2 ◆ -> 0 left).
    expect(reloadBtn.hidden).toBe(false);
    reloadBtn.click();
    await flushMicrotasks();
    expect(stub.syncCalls.at(-1)!.view.remainingCommandPips).toBe(2);

    fireBtn.click();
    await drainTimelines(stub);

    const afterSalvo = stub.syncCalls.at(-1)!;
    const mlrsAfterSalvo = afterSalvo.view.friendlyUnits.find((u) => u.id === 'north-mlrs')!;
    expect(afterSalvo.view.remainingCommandPips).toBe(0);
    expect(mlrsAfterSalvo.remainingBudgetMeters).toBeGreaterThan(0);
    expect(mlrsAfterSalvo.lockResetCleared).toBe(false);
    expect(endTurnBtn.dataset.endTurnReady).toBe('false');

    // First End Turn click warns instead of throwing away the free escape Scoot.
    endTurnBtn.click();
    await flushMicrotasks();
    expect(endTurnBtn.textContent).toBe('Leave free Scoot?');
    expect(endTurnBtn.dataset.confirmEndTurn).toBe('true');
    expect(stub.pendingTimelines).toHaveLength(0);

    // Taking the free Scoot past the lock-reset ring clears the warning and highlights End Turn.
    expect(afterSalvo.interaction.mode).toBe('scoot');
    const clearDist = mlrsAfterSalvo.scootClearanceRadiusMeters + 2;
    stub.callbacks!.onTerrainClick(
      { x: mlrsAfterSalvo.position.x + clearDist, y: 0, z: mlrsAfterSalvo.position.z },
      { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false },
    );
    await drainTimelines(stub);

    const mlrsCleared = stub.syncCalls
      .at(-1)!
      .view.friendlyUnits.find((u) => u.id === 'north-mlrs')!;
    expect(mlrsCleared.lockResetCleared).toBe(true);
    expect(endTurnBtn.textContent).toBe('End Turn');
    expect(endTurnBtn.dataset.confirmEndTurn).toBe('false');
    expect(endTurnBtn.dataset.endTurnReady).toBe('true');

    // Now a single click ends the turn cleanly.
    endTurnBtn.click();
    await flushMicrotasks();
    expect(stub.pendingTimelines.length).toBeGreaterThanOrEqual(1);
    await drainTimelines(stub);
    expect(stub.syncCalls.at(-1)!.view.turnNumber).toBe(3);
  });
});
