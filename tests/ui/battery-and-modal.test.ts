// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { HudHandlers, HudState } from '../../src/contracts/client';
import { DEFAULT_DIFFICULTY_PRESET, type MatchOutcome } from '../../src/contracts/sim';
import { mountHud } from '../../src/ui';

function makeHudState(overrides: Partial<HudState> = {}): HudState {
  return {
    turnNumber: 3,
    viewerSide: 'north',
    activeSide: 'north',
    playbackPhase: 'idle',
    difficulty: DEFAULT_DIFFICULTY_PRESET,
    wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
    previousWind: null,
    cameraYawRad: 0,
    activeBookmark: 'valley',
    friendlyUnits: [
      {
        id: 'north-howitzer',
        side: 'north',
        unitClass: 'howitzer',
        position: { x: -26, y: 0, z: -80 },
        hp: 0,
        maxHp: 100,
        destroyed: true,
        movementBudgetMeters: 30,
        remainingBudgetMeters: 30,
        needsReload: false,
        overclocked: false,
        isPinned: false,
        fireActionSpent: true,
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
        position: { x: 26, y: 0, z: -68 },
        hp: 0,
        maxHp: 70,
        destroyed: true,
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
    opposingUnits: [
      { id: 'south-howitzer', unitClass: 'howitzer', visibility: 'destroyed' },
      { id: 'south-mlrs', unitClass: 'mlrs', visibility: 'destroyed' },
    ],
    intel: { deploymentZone: null, originZones: [], impactContacts: [] },
    selectedUnitId: 'north-howitzer',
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
  };
}

describe('Battery cards and Match-End modal HUD states (Defeat, Draw, Destroyed cards)', () => {
  it('renders Defeat and Draw Match-End modals with None survivors and wires New Match / Inspect handlers', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const handlers = makeHandlers();
    const hud = mountHud(container, handlers);

    const drawOutcome: MatchOutcome = {
      winner: null,
      stats: {
        turnsElapsed: 3,
        cratersCarved: 5,
        seed: 999,
        bySide: {
          north: { shotsFired: 3, hits: 2, survivingUnits: [] },
          south: { shotsFired: 2, hits: 2, survivingUnits: [] },
        },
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
      container.querySelector<HTMLElement>('[data-unit-card="north-howitzer"]')?.dataset.unitState,
    ).toBe('destroyed');
    expect(container.querySelector('[data-unit-hp="north-howitzer"]')?.textContent).toBe('0 / 100 HP');

    // Switch to Defeat outcome (south won while viewer is north)
    hud.update(makeHudState({ matchOutcome: { ...drawOutcome, winner: 'south' } }));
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

describe('Command Pips and Manual Reload in the HUD (#111)', () => {
  const [howitzer, mlrs] = makeHudState().friendlyUnits;
  const alive = [
    { ...howitzer!, hp: 100, destroyed: false, fireActionSpent: false, remainingBudgetMeters: 0 },
    { ...mlrs!, hp: 70, destroyed: false, remainingBudgetMeters: 0 },
  ];

  function mount() {
    const container = document.createElement('div');
    const handlers = makeHandlers();
    const hud = mountHud(container, handlers);
    const show = (overrides: Partial<HudState>): void =>
      hud.update(makeHudState({ friendlyUnits: alive, canFire: true, canScoot: true, ...overrides }));
    const find = (selector: string) => container.querySelector<HTMLElement>(selector)!;
    const button = (action: string) =>
      container.querySelector<HTMLButtonElement>(`[data-hud-action="${action}"]`)!;
    return { handlers, show, find, button };
  }

  it('shows every Pip of the turn as spent or available, in signs and in words', () => {
    const { show, find } = mount();
    const meter = () => find('[data-hud-command-pips]');
    const signs = () => [...meter().querySelectorAll('[data-pip]')].map((el) => el.textContent).join('');
    for (const [left, expected] of [[3, '◆◆◆'], [2, '◆◆◇'], [1, '◆◇◇'], [0, '◇◇◇']] as const) {
      show({ remainingCommandPips: left });
      expect(signs()).toBe(expected);
      expect(meter().getAttribute('aria-label')).toBe(`${left} of 3 Command Pips left`);
    }
    expect(find('[data-hud-fire-status="true"]').textContent).toBe('NO PIPS LEFT');
  });

  it('prices the Fire button and says when a Salvo costs more than is left (issue #135)', () => {
    const { show, find, button } = mount();
    const status = () => find('[data-hud-fire-status="true"]').textContent;
    show({ selectedUnitId: 'north-howitzer', firePipCost: 1, remainingCommandPips: 1 });
    expect(button('fire').textContent).toContain('1 ◆');
    expect(status()).toBe('READY');
    show({ selectedUnitId: 'north-mlrs', firePipCost: 2, remainingCommandPips: 1, canFire: false });
    expect(button('fire').textContent).toContain('2 ◆');
    expect(button('fire').disabled).toBe(true);
    expect(status()).toBe('NEEDS 2 ◆');
  });

  it('puts Reload where Fire was while the rack is empty', () => {
    const { handlers, show, find, button } = mount();
    const empty = [alive[0]!, { ...alive[1]!, needsReload: true }];
    show({ friendlyUnits: empty, selectedUnitId: 'north-mlrs', canFire: false, canReload: true });
    expect(button('fire').hidden).toBe(true);
    expect(button('reload').hidden).toBe(false);
    expect(find('[data-unit-needs-reload="north-mlrs"]').textContent).toBe('Needs Reload · 1 ◆');
    button('reload').click();
    expect(handlers.onReload).toHaveBeenCalledTimes(1);

    show({ friendlyUnits: empty, selectedUnitId: 'north-mlrs', canReload: false, remainingCommandPips: 0 });
    expect(button('reload').disabled).toBe(true);
    show({ friendlyUnits: empty, selectedUnitId: 'north-howitzer' });
    expect([button('fire').hidden, button('reload').hidden]).toEqual([false, true]);
  });

  it('prices the hovered Scoot path at 0 or 1 Pip', () => {
    const { show, find } = mount();
    const path = {
      valid: true,
      waypoints: [],
      costMeters: 10,
      remainingBudgetMeters: 8,
      clearsScootLock: true,
    };
    show({ mode: 'scoot', hoveredScootPath: { ...path, commandPipCost: 1 } });
    expect(find('[data-hud-scoot-hover="true"]').textContent).toContain('1 ◆');
    expect(find('[data-hud-scoot-hover="true"]').dataset.pipCost).toBe('1');
    show({ mode: 'scoot', hoveredScootPath: { ...path, commandPipCost: 0 } });
    expect(find('[data-hud-scoot-hover="true"]').textContent).toContain('0 ◆');
  });

  it('asks before ending a turn with Pips unspent, naming how many', () => {
    const { show, button } = mount();
    show({ confirmingEndTurn: true });
    expect(button('end-turn').textContent).toBe('Confirm Hold Fire?');
    show({
      confirmingEndTurn: true,
      remainingCommandPips: 1,
      friendlyUnits: [{ ...alive[0]!, fireActionSpent: true }, alive[1]!],
    });
    expect(button('end-turn').textContent).toBe('Leave 1 ◆ unspent?');
  });

  it('asks before leaving a free Scoot with 0 Pips left, and highlights End Turn once all actions are spent', () => {
    const { show, button } = mount();
    show({
      remainingCommandPips: 0,
      hasUnspentCommandPips: false,
      hasUnspentFreeScoot: true,
      confirmingEndTurn: false,
    });
    expect(button('end-turn').dataset.endTurnReady).toBe('false');

    show({
      remainingCommandPips: 0,
      hasUnspentCommandPips: false,
      hasUnspentFreeScoot: true,
      confirmingEndTurn: true,
    });
    expect(button('end-turn').textContent).toBe('Leave free Scoot?');
    expect(button('end-turn').dataset.endTurnReady).toBe('false');

    show({
      remainingCommandPips: 0,
      hasUnspentCommandPips: false,
      hasUnspentFreeScoot: false,
      confirmingEndTurn: false,
    });
    expect(button('end-turn').textContent).toBe('End Turn');
    expect(button('end-turn').dataset.endTurnReady).toBe('true');

    // Never highlights while playback is active or match is over.
    show({
      remainingCommandPips: 0,
      hasUnspentCommandPips: false,
      hasUnspentFreeScoot: false,
      playbackPhase: 'outgoing_flight',
    });
    expect(button('end-turn').dataset.endTurnReady).toBe('false');
  });

  it('never tells the player to click inside footprint when Scoot has 0 m free and 0 Pips left', () => {
    const { show, find } = mount();
    show({
      mode: 'scoot',
      remainingCommandPips: 0,
      canScoot: false,
      hoveredScootPath: null,
    });
    const hover = find('[data-hud-scoot-hover="true"]');
    expect(hover.dataset.state).toBe('depleted');
    expect(hover.textContent).not.toContain('Click inside footprint');
  });

  it('marks the previous-shot bar with data-has-prev so narrow viewports can reclaim empty space', () => {
    const { show, find } = mount();
    show({ lastShotAim: null });
    expect(find('[data-hud-prev-bar="true"]').dataset.hasPrev).toBe('false');

    show({ lastShotAim: { azimuthDeg: 185, elevationDeg: 45, powerPct: 62 } });
    expect(find('[data-hud-prev-bar="true"]').dataset.hasPrev).toBe('true');
  });

  it('hides aim controls and reflects Overclocked state on the dock button for a Radar Truck', () => {
    const { show, find, button } = mount();
    const radar = {
      ...alive[0]!,
      id: 'north-radar',
      unitClass: 'radar' as const,
      hp: 60,
      maxHp: 60,
      overclocked: false,
    };
    show({
      friendlyUnits: [...alive, radar],
      selectedUnitId: 'north-radar',
      mode: 'aim',
      canFire: false,
      canOverclock: true,
      radarStatus: 'passive',
    });
    expect(find('[data-hud-arc-presets="true"]').hidden).toBe(true);
    expect(find('[data-hud-prev-bar="true"]').hidden).toBe(true);
    expect(button('overclock').hidden).toBe(false);
    expect(button('overclock').textContent).toBe('Overclock · 1 ◆');
    expect(button('overclock').dataset.overclocked).toBe('false');

    show({
      friendlyUnits: [...alive, { ...radar, overclocked: true }],
      selectedUnitId: 'north-radar',
      mode: 'scoot',
      canFire: false,
      canOverclock: false,
      radarStatus: 'overclocked',
    });
    expect(button('overclock').textContent).toBe('Overclocked');
    expect(button('overclock').dataset.overclocked).toBe('true');
  });
});
