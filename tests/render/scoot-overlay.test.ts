import { describe, expect, it } from 'vitest';
import type { InteractionState } from '../../src/contracts/client';
import {
  BATTLEFIELD_CONFIG,
  UNIT_PROFILES,
  type MatchSnapshot,
  type ResolutionTimeline,
  type UnitMovedEvent,
  type Vec3,
} from '../../src/contracts/sim';
import {
  buildRoughHatchPositions,
  buildScootFootprintFillPositions,
  buildScootPathPositions,
  buildScootPerimeterPositions,
  buildSteepBlockerTickPositions,
  createScootOverlay,
  formatRemainingBudgetLabel,
  sampleMoveEventPose,
} from '../../src/render/scoot-overlay';
import { createTimelinePlayer } from '../../src/render/timeline-player';
import { computeScootField, createMatch, restoreMatch, sampleScootPath } from '../../src/sim';

function createBaseInteraction(
  overrides: Partial<InteractionState> = {},
): InteractionState {
  return {
    selectedUnitId: 'north-howitzer',
    mode: 'scoot',
    draftAim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
    arcPreset: 'standard',
    aimPreview: null,
    showGhostArc: false,
    ghostArcPoints: null,
    scootField: null,
    hoveredScootPath: null,
    hoveredTerrainPoint: null,
    playbackPhase: 'idle',
    inspectingBattlefield: false,
    ...overrides,
  };
}

describe('Scoot diorama overlay, persistent PINNED ring/badge, and Unit movement timeline interpolation (#37)', () => {
  it('builds terrain-draped footprint fill, perimeter ribbon, rough hatching, steep >32° ticks, and live hover path + remaining-budget readout', () => {
    const verts = BATTLEFIELD_CONFIG.gridVertices;
    const initialHeights = new Float32Array(verts * verts);
    const heights = new Float32Array(verts * verts);

    // Rough crater terrace at x in [-20, -14], steep >32° cliff wall at x in [-10, -6]
    for (let iz = 0; iz < verts; iz += 1) {
      const wz = -128 + iz * 2;
      for (let ix = 0; ix < verts; ix += 1) {
        const wx = -128 + ix * 2;
        if (wx >= -20 && wx <= -14 && wz >= -56 && wz <= -44) {
          heights[iz * verts + ix] = -0.5;
        }
        if (wx >= -10 && wx <= -6 && wz >= -56 && wz <= -44) {
          heights[iz * verts + ix] = 5.0;
        }
      }
    }

    const base = createMatch({ seed: 37, flatTerrain: true });
    const snap = base.exportSnapshot();
    const modified: MatchSnapshot = {
      ...snap,
      state: {
        ...snap.state,
        initialHeights: Array.from(initialHeights),
        heights: Array.from(heights),
        units: [
          {
            id: 'north-howitzer',
            side: 'north',
            unitClass: 'howitzer',
            x: -29,
            z: -49,
            hp: 100,
            remainingBudgetMeters: 30,
            needsReload: false,
            isPinned: false,
            fireActionSpent: true,
            counterBatteryLockLevel: 1,
            lastFiredPosition: { x: -29, z: -49 },
            destroyedOnTurn: null,
          },
          {
            id: 'north-mlrs',
            side: 'north',
            unitClass: 'mlrs',
            x: 40,
            z: -50,
            hp: 70,
            remainingBudgetMeters: 48,
            needsReload: false,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: null,
          },
          {
            id: 'south-howitzer',
            side: 'south',
            unitClass: 'howitzer',
            x: 30,
            z: 70,
            hp: 100,
            remainingBudgetMeters: 30,
            needsReload: false,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: null,
          },
          {
            id: 'south-mlrs',
            side: 'south',
            unitClass: 'mlrs',
            x: -30,
            z: 70,
            hp: 70,
            remainingBudgetMeters: 48,
            needsReload: false,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: null,
          },
        ],
      },
    };
    const engine = restoreMatch(modified);
    const view = engine.getFactionView('north');
    const field = computeScootField(view, 'north-howitzer');
    const hovered = sampleScootPath(field, { x: -29, z: -31 }); // 18 m South -> clears 15 m lock ring!

    expect(hovered.valid).toBe(true);
    expect(hovered.clearsScootLock).toBe(true);
    expect(formatRemainingBudgetLabel(hovered)).toBe('0 ◆ · 12m left · ✓');
    const masked = { cover: 'masked', multiplier: 1.4, defeatedByOverclock: false, inChaff: false, totalMultiplier: 1.4 } as const;
    expect(formatRemainingBudgetLabel(hovered, masked)).toBe('0 ◆ · 12m left · ✓ · Masked');
    expect(formatRemainingBudgetLabel(hovered, { ...masked, cover: 'exposed' })).not.toContain('sked');
    expect(formatRemainingBudgetLabel(hovered, { ...masked, defeatedByOverclock: true })).not.toContain('sked');

    expect(buildScootFootprintFillPositions(field, view.terrain).length).toBeGreaterThan(0);
    expect(buildScootPerimeterPositions(field, view.terrain).length).toBeGreaterThan(0);
    expect(buildRoughHatchPositions(field, view.terrain).length).toBeGreaterThan(0);
    expect(buildSteepBlockerTickPositions(field.steepEdges, view.terrain).length).toBeGreaterThan(0);
    expect(buildScootPathPositions(hovered, view.terrain).length).toBeGreaterThanOrEqual(6);

    const overlay = createScootOverlay();
    overlay.sync(
      view,
      createBaseInteraction({
        mode: 'scoot',
        scootField: field,
        hoveredScootPath: hovered,
      }),
    );

    expect(overlay.footprintGroup.visible).toBe(true);
    expect(overlay.hoverPathLine.visible).toBe(true);
    expect(overlay.destinationRing.visible).toBe(true);
    expect(overlay.budgetReadoutSprite.visible).toBe(true);
    expect(overlay.budgetReadoutSprite.userData.label).toBe('0 ◆ · 12m left · ✓');
    expect(overlay.pinnedGroup.children).toHaveLength(0);

    // Switching to Aim mode hides the scoot footprint cleanly
    overlay.sync(view, createBaseInteraction({ mode: 'aim', scootField: null }));
    expect(overlay.footprintGroup.visible).toBe(false);

    overlay.dispose();
  });

  it('displays persistent PINNED ring and PINNED badge on the diorama in both Aim and Scoot modes', () => {
    const verts = BATTLEFIELD_CONFIG.gridVertices;
    const heights = new Float32Array(verts * verts);
    for (let iz = 0; iz < verts; iz += 1) {
      const wz = -128 + iz * 2;
      for (let ix = 0; ix < verts; ix += 1) {
        const wx = -128 + ix * 2;
        const d = Math.hypot(wx - -29, wz - -49);
        if (d > 2.2 && d < 8.5) {
          heights[iz * verts + ix] = 6.0;
        }
      }
    }

    const base = createMatch({ seed: 37, flatTerrain: true });
    const snap = base.exportSnapshot();
    const pinnedSnap: MatchSnapshot = {
      ...snap,
      state: {
        ...snap.state,
        initialHeights: Array.from(heights),
        heights: Array.from(heights),
        units: [
          {
            id: 'north-howitzer',
            side: 'north',
            unitClass: 'howitzer',
            x: -29,
            z: -49,
            hp: 100,
            remainingBudgetMeters: UNIT_PROFILES.howitzer.movementBudgetMeters,
            needsReload: false,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: null,
          },
          {
            id: 'north-mlrs',
            side: 'north',
            unitClass: 'mlrs',
            x: 40,
            z: -50,
            hp: 70,
            remainingBudgetMeters: UNIT_PROFILES.mlrs.movementBudgetMeters,
            needsReload: false,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: null,
          },
          {
            id: 'south-howitzer',
            side: 'south',
            unitClass: 'howitzer',
            x: 30,
            z: 70,
            hp: 100,
            remainingBudgetMeters: 30,
            needsReload: false,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: null,
          },
          {
            id: 'south-mlrs',
            side: 'south',
            unitClass: 'mlrs',
            x: -30,
            z: 70,
            hp: 70,
            remainingBudgetMeters: 48,
            needsReload: false,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: null,
          },
        ],
      },
    };
    const engine = restoreMatch(pinnedSnap);
    const view = engine.getFactionView('north');
    expect(view.friendlyUnits.find((u) => u.id === 'north-howitzer')!.isPinned).toBe(true);

    const overlay = createScootOverlay();
    overlay.sync(view, createBaseInteraction({ mode: 'aim', scootField: null }));
    expect(overlay.footprintGroup.visible).toBe(false);
    expect(overlay.pinnedGroup.children).toHaveLength(1);
    const marker = overlay.pinnedGroup.children[0]!;
    expect(marker.name).toBe('pinned-marker-north-howitzer');
    expect(marker.visible).toBe(true);
    const badge = marker.getObjectByName('pinned-badge-north-howitzer');
    expect(badge?.userData.label).toBe('PINNED');

    overlay.dispose();
  });

  it('smoothly interpolates UnitMovedEvent waypoints and heading across timeline playback', async () => {
    const moveEvent: UnitMovedEvent = {
      type: 'unit_moved',
      timeSec: 0,
      durationSec: 1.0,
      side: 'north',
      unitId: 'north-howitzer',
      waypoints: [
        { x: 0, y: 0, z: 0 },
        { x: 10, y: 1, z: 0 },
        { x: 10, y: 2, z: 10 },
      ],
      costMeters: 20.1,
      remainingBudgetMeters: 9.9,
      commandPipCost: 1,
      lockResetCleared: true,
    };

    const startPose = sampleMoveEventPose(moveEvent, 0);
    expect(startPose.position).toEqual({ x: 0, y: 0, z: 0 });
    expect(startPose.headingRad).toBeCloseTo(Math.PI / 2, 4); // East = +90°

    const midPose = sampleMoveEventPose(moveEvent, 0.5);
    expect(midPose.position.x).toBeCloseTo(10, 2);
    expect(midPose.position.z).toBeCloseTo(0, 2);

    const endPose = sampleMoveEventPose(moveEvent, 1.0);
    expect(endPose.position).toEqual({ x: 10, y: 2, z: 10 });
    expect(endPose.headingRad).toBeCloseTo(Math.PI, 4); // South = 180°

    const recorded: Array<{ unitId: string; pos: Vec3 }> = [];
    const player = createTimelinePlayer({
      onShellPose: () => {},
      onShellVisibility: () => {},
      onApplyCraterPatch: () => {},
      onImpactEffect: () => {},
      onUnitMovePose: (unitId, pos) => recorded.push({ unitId, pos }),
    });

    const timeline: ResolutionTimeline = {
      viewerSide: 'north',
      durationSec: 1.0,
      events: [moveEvent],
    };

    const done = player.play(timeline, () => {});
    for (let i = 0; i < 12; i += 1) {
      player.tick(0.1);
    }
    await done;

    expect(recorded.length).toBeGreaterThanOrEqual(5);
    expect(recorded[0]!.unitId).toBe('north-howitzer');
    expect(recorded[recorded.length - 1]!.pos.x).toBeCloseTo(10, 3);
    expect(recorded[recorded.length - 1]!.pos.z).toBeCloseTo(10, 3);
  });
});
