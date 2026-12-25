// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { HudHandlers, HudState } from '../../src/contracts/client';
import { DEFAULT_DIFFICULTY_PRESET } from '../../src/contracts/sim';
import { mountHud } from '../../src/ui';

function createFixtureHudState(): HudState {
  return {
    turnNumber: 1,
    viewerSide: 'north',
    activeSide: 'north',
    playbackPhase: 'idle',
    difficulty: DEFAULT_DIFFICULTY_PRESET,
    wind: { x: 0.8, z: -0.6, speed: 1.0, headingDeg: 53.13 },
    previousWind: null,
    cameraYawRad: 0,
    activeBookmark: 'valley',
    friendlyUnits: [],
    opposingUnits: [],
    intel: {
      deploymentZone: null,
      originZones: [],
      impactContacts: [],
    },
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

describe('Vitest jsdom HUD smoke test', () => {
  it('mounts, updates, pushes toasts, and disposes the HUD shell cleanly in jsdom', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);

    const hud = mountHud(container, createNoopHandlers());
    expect(container.querySelector('[data-hud-root="true"]')).not.toBeNull();

    hud.update(createFixtureHudState());
    expect(container.querySelector('[data-hud-status="true"]')?.textContent).toBe(
      'Turn 1 · NORTH',
    );

    hud.pushToast({ message: 'Enemy battery held fire — no radar contact', tone: 'info' });
    const toast = container.querySelector('[data-toast-tone="info"]');
    expect(toast?.textContent).toBe('Enemy battery held fire — no radar contact');

    hud.dispose();
    expect(container.querySelector('[data-hud-root="true"]')).toBeNull();
    container.remove();
  });
});
