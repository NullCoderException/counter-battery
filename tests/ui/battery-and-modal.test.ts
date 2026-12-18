// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { HudHandlers, HudState } from '../../src/contracts/client';
import { DEFAULT_DIFFICULTY_PRESET, type MatchOutcome } from '../../src/contracts/sim';
import { mountHud } from '../../src/ui';

function makeHudState(overrides: Partial<HudState> = {}): HudState {
  return {
    turnNumber: 3,
    activeSide: 'player',
    playbackPhase: 'idle',
    difficulty: DEFAULT_DIFFICULTY_PRESET,
    wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
    previousWind: null,
    cameraYawRad: 0,
    activeBookmark: 'valley',
    friendlyUnits: [
      {
        id: 'player-howitzer',
        side: 'player',
        unitClass: 'howitzer',
        position: { x: -26, y: 0, z: -80 },
        hp: 0,
        maxHp: 100,
        destroyed: true,
        movementBudgetMeters: 30,
        remainingBudgetMeters: 30,
        reloadCooldownTurns: 0,
        isPinned: false,
        fireActionSpent: true,
        counterBatteryLockLevel: 1,
        lastFiredPosition: null,
        scootClearanceRadiusMeters: 15,
        lockResetCleared: true,
      },
      {
        id: 'player-mlrs',
        side: 'player',
        unitClass: 'mlrs',
        position: { x: 26, y: 0, z: -68 },
        hp: 0,
        maxHp: 70,
        destroyed: true,
        movementBudgetMeters: 48,
        remainingBudgetMeters: 48,
        reloadCooldownTurns: 0,
        isPinned: false,
        fireActionSpent: false,
        counterBatteryLockLevel: 1,
        lastFiredPosition: null,
        scootClearanceRadiusMeters: 24,
        lockResetCleared: true,
      },
    ],
    opposingUnits: [
      { id: 'ai-howitzer', unitClass: 'howitzer', visibility: 'destroyed' },
      { id: 'ai-mlrs', unitClass: 'mlrs', visibility: 'destroyed' },
    ],
    intel: { deploymentZone: null, originZones: [], impactContacts: [] },
    selectedUnitId: 'player-howitzer',
    activatedUnitId: 'player-howitzer',
    mode: 'aim',
    draftAim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 50 },
    arcPreset: 'standard',
    clipRisk: null,
    canFire: false,
    canScoot: false,
    hasUnusedFireAction: false,
    confirmingHoldFire: false,
    lastShotAim: null,
    showGhostArc: false,
    hoveredScootPath: null,
    hotkeyOverlayOpen: false,
    matchStartOpen: false,
    matchOutcome: null,
    inspectingBattlefield: false,
    statusPillText: null,
    ...overrides,
  };
}

function makeHandlers(): HudHandlers {
  return {
    onSelectUnit: vi.fn(),
    onSetMode: vi.fn(),
    onChangeAim: vi.fn(),
    onSelectArcPreset: vi.fn(),
    onLoadLastShot: vi.fn(),
    onToggleGhostArc: vi.fn(),
    onFire: vi.fn(),
    onEndTurn: vi.fn(),
    onFocusBookmark: vi.fn(),
    onFocusIntel: vi.fn(),
    onNewMatch: vi.fn(),
    onToggleInspect: vi.fn(),
  };
}

describe('Battery cards and Match-End modal HUD states (Defeat, Draw, Destroyed cards)', () => {
  it('renders Defeat and Draw Match-End modals with None survivors and wires New Match / Inspect handlers', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const handlers = makeHandlers();
    const hud = mountHud(container, handlers);

    const drawOutcome: MatchOutcome = {
      result: 'draw',
      stats: {
        turnsElapsed: 3,
        playerShotsFired: 3,
        playerHits: 2,
        aiShotsFired: 2,
        aiHits: 2,
        cratersCarved: 5,
        survivingPlayerUnits: [],
        seed: 999,
      },
    };

    hud.update(makeHudState({ matchOutcome: drawOutcome }));
    const modal = container.querySelector<HTMLElement>('[data-match-end-modal="true"]')!;
    expect(modal.hidden).toBe(false);
    expect(modal.dataset.matchResult).toBe('draw');
    expect(container.querySelector('[data-match-end-title="true"]')?.textContent).toBe('Draw');
    expect(container.querySelector('[data-match-stat="survivors"]')?.textContent).toBe('None');
    expect(container.querySelector('[data-match-stat="seed"]')?.textContent).toBe('999');

    // Destroyed cards show DESTROYED state & 0 HP
    expect(
      container.querySelector<HTMLElement>('[data-unit-card="player-howitzer"]')?.dataset.unitState,
    ).toBe('destroyed');
    expect(container.querySelector('[data-unit-hp="player-howitzer"]')?.textContent).toBe('0 / 100 HP');

    // Switch to Defeat outcome
    hud.update(makeHudState({ matchOutcome: { ...drawOutcome, result: 'defeat' } }));
    expect(modal.dataset.matchResult).toBe('defeat');
    expect(container.querySelector('[data-match-end-title="true"]')?.textContent).toBe('Defeat');

    container.querySelector<HTMLButtonElement>('[data-hud-action="new-match"]')!.click();
    expect(handlers.onNewMatch).toHaveBeenCalledWith(DEFAULT_DIFFICULTY_PRESET);

    container.querySelector<HTMLButtonElement>('[data-hud-action="inspect-battlefield"]')!.click();
    expect(handlers.onToggleInspect).toHaveBeenCalledTimes(1);

    hud.dispose();
    container.remove();
  });
});
