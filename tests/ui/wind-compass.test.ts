// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { HudHandlers, HudState } from '../../src/contracts/client';
import { DEFAULT_DIFFICULTY_PRESET, UNIT_PROFILES } from '../../src/contracts/sim';
import { mountHud } from '../../src/ui';

function createBaseHudState(overrides: Partial<HudState> = {}): HudState {
  return {
    turnNumber: 2,
    viewerSide: 'north',
    activeSide: 'north',
    playbackPhase: 'idle',
    difficulty: DEFAULT_DIFFICULTY_PRESET,
    wind: { x: 1.5, z: 0, speed: 1.5, headingDeg: 90 },
    previousWind: { x: 1.0, z: -0.6, speed: 1.2, headingDeg: 75 },
    cameraYawRad: 0,
    activeBookmark: 'valley',
    friendlyUnits: [
      {
        id: 'north-howitzer',
        side: 'north',
        unitClass: 'howitzer',
        position: { x: 0, y: 0, z: -80 },
        hp: 100,
        maxHp: UNIT_PROFILES.howitzer.maxHp,
        destroyed: false,
        movementBudgetMeters: 30,
        remainingBudgetMeters: 30,
        needsReload: false,
        overclocked: false,
        isPinned: false,
        fireActionSpent: false,
        remainingChaffRounds: 0,
        counterBatteryLockLevel: 1,
        lastFiredPosition: null,
        scootClearanceRadiusMeters: 15,
        lockResetCleared: true,
      },
      {
        id: 'north-mlrs',
        side: 'north',
        unitClass: 'mlrs',
        position: { x: 50, y: 0, z: -80 },
        hp: 70,
        maxHp: UNIT_PROFILES.mlrs.maxHp,
        destroyed: false,
        movementBudgetMeters: 48,
        remainingBudgetMeters: 48,
        needsReload: false,
        overclocked: false,
        isPinned: false,
        fireActionSpent: false,
        remainingChaffRounds: 0,
        counterBatteryLockLevel: 1,
        lastFiredPosition: null,
        scootClearanceRadiusMeters: 24,
        lockResetCleared: true,
      },
    ],
    opposingUnits: [],
    intel: { deploymentZone: null, originZones: [], impactContacts: [] },
    selectedUnitId: 'north-howitzer',
    commandPipsPerTurn: 3,
    remainingCommandPips: 3,
    firePipCost: 1,
    mode: 'aim',
    draftAim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 50 },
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
    ...overrides,
  };
}

function createNoopHandlers(): HudHandlers {
  return {
    onSelectUnit: () => {},
    onSetMode: () => {},
    onChangeAim: () => {},
    onSelectArcPreset: () => {},
    onLoadLastShot: () => {},
    onToggleGhostArc: () => {},
    onFire: () => {},
    onReload: () => {},
    onOverclock: () => {},
    onEndTurn: () => {},
    onFocusBookmark: () => {},
    onFocusIntel: () => {},
    onNewMatch: () => {},
    onToggleInspect: () => {},
  };
}

describe('Wind compass HUD widget (public src/ui seam)', () => {
  it('rotates arrow and North bezel relative to cameraYawRad, shows numeric strength and previous-turn delta, and highlights 1.5x for MLRS', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const hud = mountHud(container, createNoopHandlers());

    // Looking North (yaw = 0) with East wind (90°): arrow points right (90°)
    hud.update(createBaseHudState({ cameraYawRad: 0, selectedUnitId: 'north-howitzer' }));
    const compass = container.querySelector<HTMLElement>('[data-wind-compass="true"]')!;
    const arrow = compass.querySelector<HTMLElement>('[data-wind-arrow="true"]')!;
    const north = compass.querySelector<HTMLElement>('[data-wind-north="true"]')!;
    const speedEl = compass.querySelector<HTMLElement>('[data-wind-speed="true"]')!;
    const deltaEl = compass.querySelector<HTMLElement>('[data-wind-delta="true"]')!;
    const badgeEl = compass.querySelector<HTMLElement>('[data-wind-sensitivity-badge="true"]')!;

    expect(Number(arrow.dataset.windRelativeDeg)).toBeCloseTo(90, 2);
    expect(Number(north.dataset.northRelativeDeg)).toBeCloseTo(0, 2);
    expect(speedEl.textContent).toContain('1.50');
    expect(deltaEl.textContent).toContain('+0.30');
    expect(deltaEl.textContent).toContain('+15°');
    expect(badgeEl.textContent).toContain('1.0×');
    expect(badgeEl.dataset.highlighted).toBe('false');

    // Orbit camera 180° to look South (yaw = π) with East wind (90°): East is now LEFT (270°), North is BOTTOM (180°)
    hud.update(createBaseHudState({ cameraYawRad: Math.PI, selectedUnitId: 'north-mlrs' }));
    expect(Number(arrow.dataset.windRelativeDeg)).toBeCloseTo(270, 2);
    expect(Number(north.dataset.northRelativeDeg)).toBeCloseTo(180, 2);
    expect(badgeEl.textContent).toContain('1.5×');
    expect(badgeEl.dataset.highlighted).toBe('true');

    hud.dispose();
    container.remove();
  });
});
