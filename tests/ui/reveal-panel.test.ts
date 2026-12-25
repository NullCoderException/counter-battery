// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { HudHandlers, HudState, RevealOverlayModel } from '../../src/contracts/client';
import { DEFAULT_DIFFICULTY_PRESET, type MatchOutcome } from '../../src/contracts/sim';
import { mountHud } from '../../src/ui';

const OUTCOME: MatchOutcome = {
  winner: 'north',
  stats: {
    turnsElapsed: 4,
    cratersCarved: 7,
    seed: 7,
    bySide: {
      north: { shotsFired: 4, hits: 2, survivingUnits: [] },
      south: { shotsFired: 3, hits: 1, survivingUnits: [] },
    },
  },
};

const MODEL: RevealOverlayModel = {
  viewerSide: 'north',
  enemyUnits: [
    { unitId: 'south-howitzer', unitClass: 'howitzer', position: { x: 4, z: 90 }, hp: 0, maxHp: 100, destroyed: true },
    { unitId: 'south-mlrs', unitClass: 'mlrs', position: { x: 60, z: 80 }, hp: 0, maxHp: 70, destroyed: true },
  ],
  scootTracks: [],
  impacts: [],
  pipSpends: [
    { side: 'north', fire: 4, chaff: 0, scoot: 2, reload: 1, overclock: 1 },
    { side: 'south', fire: 3, chaff: 0, scoot: 1, reload: 1, overclock: 1 },
  ],
  radarLosses: [{ side: 'south', turnNumber: 3 }],
  closestMisses: [
    {
      targetUnitId: 'south-howitzer',
      targetUnitClass: 'howitzer',
      targetPosition: { x: 4, z: 90 },
      projectileId: 'p-1',
      impactPosition: { x: 4, y: 0, z: 66.55 },
      turnNumber: 2,
      distanceMeters: 23.45,
    },
  ],
  damageLog: [
    { turnNumber: 1, actingSide: 'south', unitId: 'north-mlrs', unitSide: 'north', unitClass: 'mlrs', damage: 20, remainingHp: 50, destroyed: false },
    { turnNumber: 3, actingSide: 'north', unitId: 'south-howitzer', unitSide: 'south', unitClass: 'howitzer', damage: 60, remainingHp: 40, destroyed: false },
    { turnNumber: 3, actingSide: 'north', unitId: 'south-mlrs', unitSide: 'south', unitClass: 'mlrs', damage: 70, remainingHp: 0, destroyed: true },
  ],
};

function makeHudState(overrides: Partial<HudState> = {}): HudState {
  return {
    turnNumber: 4,
    viewerSide: 'north',
    activeSide: 'north',
    playbackPhase: 'idle',
    difficulty: DEFAULT_DIFFICULTY_PRESET,
    wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
    previousWind: null,
    cameraYawRad: 0,
    activeBookmark: 'valley',
    friendlyUnits: [],
    opposingUnits: [],
    intel: { deploymentZone: null, originZones: [], impactContacts: [] },
    selectedUnitId: null,
    commandPipsPerTurn: 3,
    remainingCommandPips: 3,
    firePipCost: 1,
    mode: 'aim',
    draftAim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 50 },
    arcPreset: 'standard',
    clipRisk: null,
    canFire: false,
    canScoot: false,
    canReload: false,
    canOverclock: false,
    radarStatus: null,
    hasUnspentCommandPips: false,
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

function makeHandlers(): HudHandlers {
  return {
    onSelectUnit: vi.fn(),
    onSetMode: vi.fn(),
    onChangeAim: vi.fn(),
    onSelectArcPreset: vi.fn(),
    onLoadLastShot: vi.fn(),
    onToggleGhostArc: vi.fn(),
    onFire: vi.fn(),
    onReload: vi.fn(),
    onOverclock: vi.fn(),
    onEndTurn: vi.fn(),
    onFocusBookmark: vi.fn(),
    onFocusIntel: vi.fn(),
    onNewMatch: vi.fn(),
    onToggleInspect: vi.fn(),
    onToggleReveal: vi.fn(),
  };
}

describe('Reveal control and panel (#79)', () => {
  it('is absent during live play and in the summary modal, and present in Inspect Battlefield after the match', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const handlers = makeHandlers();
    const hud = mountHud(container, handlers);
    const toggle = () => container.querySelector<HTMLButtonElement>('[data-hud-action="toggle-reveal"]');
    const panel = () => container.querySelector<HTMLElement>('[data-reveal-panel="true"]');

    hud.update(makeHudState());
    expect(toggle()).toBeNull();
    expect(panel()).toBeNull();

    // A live match never shows it, even if a model were somehow supplied.
    hud.update(makeHudState({ inspectingBattlefield: true, reveal: { active: true, model: MODEL } }));
    expect(toggle()).toBeNull();
    expect(panel()).toBeNull();

    hud.update(makeHudState({ matchOutcome: OUTCOME, reveal: { active: false, model: MODEL } }));
    expect(toggle()).toBeNull();

    hud.update(
      makeHudState({
        matchOutcome: OUTCOME,
        inspectingBattlefield: true,
        reveal: { active: false, model: MODEL },
      }),
    );
    expect(toggle()).not.toBeNull();
    expect(toggle()!.textContent).toBe('Reveal');
    expect(panel()).toBeNull();
    toggle()!.click();
    expect(handlers.onToggleReveal).toHaveBeenCalledTimes(1);

    hud.update(
      makeHudState({
        matchOutcome: OUTCOME,
        inspectingBattlefield: true,
        reveal: { active: true, model: MODEL },
      }),
    );
    expect(toggle()!.getAttribute('aria-pressed')).toBe('true');
    expect(toggle()!.textContent).toBe('Hide Reveal');
    expect(panel()).not.toBeNull();

    const howitzerMiss = container.querySelector('[data-reveal-closest-miss="south-howitzer"]')!;
    expect(howitzerMiss.textContent).toBe('Enemy Howitzer23.4 m · Turn 2');
    expect(container.querySelector('[data-reveal-closest-miss="south-mlrs"]')!.textContent).toBe(
      'Enemy MLRSNo misses',
    );

    const log = container.querySelector('[data-reveal-damage-log="true"]')!;
    expect(Array.from(log.children).map((c) => c.textContent)).toEqual([
      'Turn 1 · Enemy fire',
      'Friendly MLRS-20 HP · 50 left',
      'Turn 3 · Your fire',
      'Enemy Howitzer-60 HP · 40 left',
      'Enemy MLRS-70 HP · Destroyed',
    ]);

    const spends = container.querySelectorAll<HTMLElement>('[data-reveal-pip-spends]');
    expect([...spends].map((row) => row.dataset.revealPipSpends)).toEqual(['north', 'south']);
    expect(spends[0]!.textContent).toContain('Fire 4');

    // Back to a live match (New Match): gone again.
    hud.update(makeHudState());
    expect(toggle()).toBeNull();
    expect(panel()).toBeNull();

    hud.dispose();
    container.remove();
  });
});
