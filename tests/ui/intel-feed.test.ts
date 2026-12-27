// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HudHandlers, HudState } from '../../src/contracts/client';
import { mountHud } from '../../src/ui';

function createBaseHudState(overrides: Partial<HudState> = {}): HudState {
  return {
    turnNumber: 2,
    viewerSide: 'north',
    activeSide: 'north',
    playbackPhase: 'idle',
    difficulty: 'standard',
    wind: { x: 0.5, z: -0.5, speed: 0.7, headingDeg: 45 },
    previousWind: null,
    cameraYawRad: 0,
    activeBookmark: 'valley',
    friendlyUnits: [
      {
        id: 'north-howitzer',
        side: 'north',
        unitClass: 'howitzer',
        position: { x: -20, y: 0, z: -70 },
        hp: 100,
        maxHp: 100,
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
        position: { x: 20, y: 0, z: -65 },
        hp: 70,
        maxHp: 70,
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
    opposingUnits: [
      { id: 'south-howitzer', unitClass: 'howitzer', visibility: 'hidden' },
      { id: 'south-mlrs', unitClass: 'mlrs', visibility: 'destroyed' },
    ],
    intel: {
      deploymentZone: {
        id: 'dz-1',
        center: { x: 10, z: 75 },
        radiusMeters: 60,
        createdOnTurn: 1,
      },
      originZones: [],
      impactContacts: [
        {
          id: 'ic-1',
          position: { x: 0, y: 0, z: 50 },
          hitBand: 'light',
          ageTurns: 0,
          freshness: 'fresh',
          createdOnTurn: 2,
        },
        {
          id: 'ic-2',
          position: { x: 3, y: 0, z: 52 },
          hitBand: 'heavy',
          ageTurns: 0,
          freshness: 'fresh',
          createdOnTurn: 2,
        },
        {
          id: 'ic-3',
          position: { x: 6, y: 0, z: 49 },
          hitBand: 'light',
          ageTurns: 0,
          freshness: 'fresh',
          createdOnTurn: 2,
        },
        {
          id: 'ic-4',
          position: { x: -40, y: 0, z: 60 },
          hitBand: 'direct',
          ageTurns: 1,
          freshness: 'aging',
          createdOnTurn: 1,
        },
      ],
    },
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

function createStubHandlers(): HudHandlers {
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

describe('Top-right Enemy Battery & Intel strip, playback pills, and 1-line toasts (mountHud seam, #38)', () => {
  let root: HTMLDivElement | null = null;

  afterEach(() => {
    vi.useRealTimers();
    root?.remove();
    root = null;
  });

  it('renders Hidden / Destroyed Enemy Battery slots and click-to-focus Impact Contact indicators without leaking hidden enemy HP or coordinates', () => {
    root = document.createElement('div');
    document.body.appendChild(root);
    const handlers = createStubHandlers();
    const hud = mountHud(root, handlers);

    hud.update(createBaseHudState());

    const intelStrip = root.querySelector<HTMLElement>('[data-hud-intel-feed="true"]');
    expect(intelStrip).not.toBeNull();

    // Enemy Battery slots show Hidden vs Destroyed cleanly
    const howSlot = root.querySelector<HTMLButtonElement>('[data-enemy-unit="south-howitzer"]')!;
    const mlrsSlot = root.querySelector<HTMLButtonElement>('[data-enemy-unit="south-mlrs"]')!;
    expect(howSlot).not.toBeNull();
    expect(mlrsSlot).not.toBeNull();
    expect(howSlot.dataset.enemyVisibility).toBe('hidden');
    expect(howSlot.textContent).toContain('Howitzer');
    expect(howSlot.textContent).toContain('Hidden');
    expect(mlrsSlot.dataset.enemyVisibility).toBe('destroyed');
    expect(mlrsSlot.textContent).toContain('MLRS');
    expect(mlrsSlot.textContent).toContain('Destroyed');

    // Clicking Destroyed slot focuses camera on that wreck via onFocusIntel('south-mlrs')
    mlrsSlot.click();
    expect(handlers.onFocusIntel).toHaveBeenCalledWith('south-mlrs');

    // Clicking Hidden slot without Origin Zone focuses Deployment Zone
    howSlot.click();
    expect(handlers.onFocusIntel).toHaveBeenCalledWith('dz-1');

    // Impact Contact indicators: < 10 m cluster (ic-1, ic-2, ic-3) coalesces to "×3 · HEAVY" focusing ic-2;
    // isolated ic-4 displays "DIRECT" focusing ic-4
    const clusterChip = root.querySelector<HTMLButtonElement>('[data-intel-focus="ic-2"]')!;
    const directChip = root.querySelector<HTMLButtonElement>('[data-intel-focus="ic-4"]')!;
    const deployChip = root.querySelector<HTMLButtonElement>('[data-intel-focus="dz-1"]')!;
    expect(clusterChip).not.toBeNull();
    expect(directChip).not.toBeNull();
    expect(deployChip).not.toBeNull();
    expect(clusterChip.textContent).toContain('×3 · HEAVY');
    expect(directChip.textContent).toContain('DIRECT');
    expect(directChip.dataset.intelFreshness).toBe('aging');

    clusterChip.click();
    expect(handlers.onFocusIntel).toHaveBeenCalledWith('ic-2');
    directChip.click();
    expect(handlers.onFocusIntel).toHaveBeenCalledWith('ic-4');

    // ADR-0001 DOM leak guard: Enemy Intel strip NEVER renders HP numbers or world coordinates
    expect(intelStrip!.innerHTML).not.toMatch(/HP/i);
    expect(intelStrip!.innerHTML).not.toContain('50');
    expect(intelStrip!.innerHTML).not.toContain('-40');

    hud.dispose();
  });

  it('transitions collapsed bottom-dock status pill from Enemy Turn -> Incoming Fire! and auto-fades 1-line toasts after ~3 s', () => {
    vi.useFakeTimers();
    root = document.createElement('div');
    document.body.appendChild(root);
    const handlers = createStubHandlers();
    const hud = mountHud(root, handlers);

    const bottomRow = root.querySelector<HTMLElement>('[data-hud-bottom="true"]')!;
    const pill = root.querySelector<HTMLElement>('[data-hud-playback-pill="true"]')!;

    hud.update(createBaseHudState({ playbackPhase: 'opposing_turn', statusPillText: 'Enemy Turn' }));
    expect(bottomRow.dataset.playbackActive).toBe('true');
    expect(pill.hidden).toBe(false);
    expect(pill.textContent).toBe('Enemy Turn');
    expect(pill.dataset.playbackPhase).toBe('opposing_turn');

    hud.update(createBaseHudState({ playbackPhase: 'incoming_fire', statusPillText: 'Incoming Fire!' }));
    expect(pill.textContent).toBe('Incoming Fire!');
    expect(pill.dataset.playbackPhase).toBe('incoming_fire');

    // Toast defaults to ~3 s auto-fade if durationMs is omitted
    hud.pushToast({ message: 'Impact Contact — Heavy Splash!', tone: 'success' });
    const toastRegion = root.querySelector<HTMLElement>('[data-hud-toasts="true"]')!;
    expect(toastRegion.textContent).toContain('Impact Contact — Heavy Splash!');

    vi.advanceTimersByTime(3100);
    expect(toastRegion.textContent).not.toContain('Impact Contact — Heavy Splash!');

    hud.dispose();
  });

  it('keeps Enemy Unit slots compact without duplicating Origin Zone lock/age metadata shown in intel chips', () => {
    root = document.createElement('div');
    document.body.appendChild(root);
    const handlers = createStubHandlers();
    const hud = mountHud(root, handlers);

    hud.update(
      createBaseHudState({
        intel: {
          deploymentZone: null,
          originZones: [
            {
              id: 'oz-how-1',
              sourceUnitId: 'south-howitzer',
              unitClass: 'howitzer',
              center: { x: -10, z: 70 },
              radiusMeters: 23.4,
              lockLevel: 2,
              ageTurns: 1,
              freshness: 'aging',
              createdOnTurn: 1,
            },
          ],
          impactContacts: [],
        },
      }),
    );

    const howSlot = root.querySelector<HTMLButtonElement>('[data-enemy-unit="south-howitzer"]')!;
    expect(howSlot.textContent).toBe('HowitzerHidden');
    expect(howSlot.querySelector('[data-origin-zone-badge]')).toBeNull();

    // Clicking the compact slot still focuses the Origin Zone, and the chip below shows full lock/age.
    howSlot.click();
    expect(handlers.onFocusIntel).toHaveBeenCalledWith('oz-how-1');
    const chip = root.querySelector<HTMLButtonElement>('[data-intel-focus="oz-how-1"]')!;
    expect(chip.textContent).toBe('HOW · L2 · Aging (1t)');

    hud.dispose();
  });
});
