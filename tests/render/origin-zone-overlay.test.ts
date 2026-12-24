import { describe, expect, it } from 'vitest';
import type { InteractionState } from '../../src/contracts/client';
import {
  BATTLEFIELD_CONFIG,
  MAX_BATTERY_UNITS,
  type DeploymentZoneIntel,
  type FriendlyUnitView,
  type ImpactContactIntel,
  type OriginZoneIntel,
  type TerrainView,
} from '../../src/contracts/sim';
import {
  ORIGIN_ZONE_FRESHNESS_STYLE,
  OVERLAY_RENDER_ORDER,
  buildOriginZoneChevronPositions,
  buildOriginZoneCoreRingPositions,
  buildOriginZonePerimeterPositions,
  computeOriginZoneBadgePosition,
  createOriginZoneOverlay,
  sortOriginZonesByPriority,
} from '../../src/render/origin-zone-overlay';
import {
  buildFriendlyClearanceRingPositions,
  createScootOverlay,
  resolveFriendlyClearanceRingState,
} from '../../src/render/scoot-overlay';
import {
  MAX_COMBINED_OVERLAY_ALPHA,
  buildOriginZoneShaderSlots,
  computeCombinedZoneTintAlpha,
  createStylizedTerrainMaterial,
} from '../../src/render/terrain-shader';

function makeFlatTerrain(): TerrainView {
  const count = BATTLEFIELD_CONFIG.gridVertices * BATTLEFIELD_CONFIG.gridVertices;
  return {
    worldSizeMeters: BATTLEFIELD_CONFIG.worldSizeMeters,
    gridCells: BATTLEFIELD_CONFIG.gridCells,
    gridVertices: BATTLEFIELD_CONFIG.gridVertices,
    cellSizeMeters: BATTLEFIELD_CONFIG.cellSizeMeters,
    playableMinCoord: BATTLEFIELD_CONFIG.playableMinCoord,
    playableMaxCoord: BATTLEFIELD_CONFIG.playableMaxCoord,
    initialHeights: new Float32Array(count),
    heights: new Float32Array(count),
  };
}

function makeOriginZone(overrides: Partial<OriginZoneIntel> = {}): OriginZoneIntel {
  return {
    id: 'oz-1',
    sourceUnitId: 'south-howitzer',
    unitClass: 'howitzer',
    center: { x: 10, z: 60 },
    radiusMeters: 36,
    lockLevel: 1,
    ageTurns: 0,
    freshness: 'fresh',
    createdOnTurn: 1,
    ...overrides,
  };
}

function makeFriendlyUnit(overrides: Partial<FriendlyUnitView> = {}): FriendlyUnitView {
  return {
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
    fireActionSpent: true,
    remainingChaffRounds: 0,
    counterBatteryLockLevel: 1,
    lastFiredPosition: { x: -20, z: -70 },
    scootClearanceRadiusMeters: 15,
    lockResetCleared: false,
    ...overrides,
  };
}

function makeInteraction(overrides: Partial<InteractionState> = {}): InteractionState {
  return {
    selectedUnitId: 'north-howitzer',
    mode: 'scoot',
    draftAim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 50 },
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

describe('Origin Zone & Friendly Scoot-Clearance overlays (#39 AC3 & AC4)', () => {
  it('enforces exact Fresh/Aging/Stale decay, <= 18% combined terrain-shader tint cap, and MLRS-over-Howitzer / fresher-over-staler priority', () => {
    expect(ORIGIN_ZONE_FRESHNESS_STYLE.fresh).toEqual({ perimeterOpacity: 1.0, fillAlpha: 0.14 });
    expect(ORIGIN_ZONE_FRESHNESS_STYLE.aging).toEqual({ perimeterOpacity: 0.55, fillAlpha: 0.05 });
    expect(ORIGIN_ZONE_FRESHNESS_STYLE.stale).toEqual({ perimeterOpacity: 0.25, fillAlpha: 0.0 });

    const howFresh = makeOriginZone({ id: 'oz-how', unitClass: 'howitzer', freshness: 'fresh', ageTurns: 0 });
    const mlrsAging = makeOriginZone({
      id: 'oz-mlrs',
      sourceUnitId: 'south-mlrs',
      unitClass: 'mlrs',
      radiusMeters: 9.75,
      lockLevel: 2,
      freshness: 'aging',
      ageTurns: 1,
    });
    const sorted = sortOriginZonesByPriority([howFresh, mlrsAging]);
    expect(sorted.map((z) => z.id)).toEqual(['oz-mlrs', 'oz-how']);

    // Overlapping Deployment Zone (0.08) + Fresh Howitzer (0.14) + Fresh MLRS (0.14) caps strictly <= 0.18
    const dz: DeploymentZoneIntel = {
      id: 'dz-1',
      center: { x: 10, z: 60 },
      radiusMeters: 60,
      createdOnTurn: 1,
    };
    const mlrsFresh = makeOriginZone({
      id: 'oz-mlrs-fresh',
      sourceUnitId: 'south-mlrs',
      unitClass: 'mlrs',
      center: { x: 10, z: 60 },
      radiusMeters: 15,
      freshness: 'fresh',
      ageTurns: 0,
    });
    const combinedAlpha = computeCombinedZoneTintAlpha(10, 60, dz, [howFresh, mlrsFresh]);
    expect(combinedAlpha).toBeLessThanOrEqual(MAX_COMBINED_OVERLAY_ALPHA);
    expect(combinedAlpha).toBeCloseTo(0.18, 6);

    // Outside playable bounds returns 0 tint
    expect(computeCombinedZoneTintAlpha(125, 60, dz, [howFresh, mlrsFresh])).toBe(0);

    // Stale zone contributes 0% fill tint
    const howStale = makeOriginZone({ freshness: 'stale', ageTurns: 3 });
    const staleSlots = buildOriginZoneShaderSlots([howStale]);
    expect(staleSlots[0]!.fillAlpha).toBe(0);
    expect(staleSlots[0]!.active).toBe(false);

    // Verify shader material uniform wiring updates cleanly
    const matHandle = createStylizedTerrainMaterial();
    matHandle.setOriginZones([howFresh, mlrsAging]);
    expect(matHandle.uniforms.uOriginGeom.value[0]!.w).toBeCloseTo(0.05, 5); // MLRS slot 0 (priority)
    expect(matHandle.uniforms.uOriginGeom.value[1]!.w).toBeCloseTo(0.14, 5); // Howitzer slot 1
    matHandle.dispose();
  });

  it('gives every opposing Unit of the largest Battery its own terrain tint slot (#120)', () => {
    const zones = Array.from({ length: MAX_BATTERY_UNITS }, (_, i) =>
      makeOriginZone({
        id: `oz-${i}`,
        sourceUnitId: i === 0 ? 'south-howitzer' : `south-howitzer-${i + 1}`,
        center: { x: -90 + i * 60, z: 60 },
        radiusMeters: 15,
        freshness: 'fresh',
        ageTurns: 0,
      }),
    );
    expect(buildOriginZoneShaderSlots(zones).filter((s) => s.active)).toHaveLength(zones.length);
    for (const zone of zones) {
      expect(computeCombinedZoneTintAlpha(zone.center.x, zone.center.z, null, zones)).toBeCloseTo(
        0.14,
        6,
      );
    }
    const matHandle = createStylizedTerrainMaterial();
    matHandle.setOriginZones(zones);
    expect(matHandle.uniforms.uOriginGeom.value.map((g) => g.w > 0)).toEqual(zones.map(() => true));
    matHandle.dispose();
  });

  it('enforces strict 5-tier overlap renderOrder stack, 1-3 inward lock chevrons + L3 core ring, and playable-clipped draped geometry', () => {
    // Tier 5 < Tier 4 < Tier 3 < Tier 2 < Tier 1
    expect(OVERLAY_RENDER_ORDER.deploymentPerimeter).toBeLessThan(OVERLAY_RENDER_ORDER.originZoneHowitzer);
    expect(OVERLAY_RENDER_ORDER.originZoneHowitzer).toBeLessThan(OVERLAY_RENDER_ORDER.originZoneMlrs);
    expect(OVERLAY_RENDER_ORDER.originZoneMlrs).toBeLessThan(OVERLAY_RENDER_ORDER.scootFootprintFill);
    expect(OVERLAY_RENDER_ORDER.scootClearanceRing).toBeLessThan(OVERLAY_RENDER_ORDER.impactContactRing);
    expect(OVERLAY_RENDER_ORDER.impactContactRing).toBeLessThan(OVERLAY_RENDER_ORDER.aimArc);
    expect(OVERLAY_RENDER_ORDER.originZoneMlrsBadge).toBeLessThan(OVERLAY_RENDER_ORDER.impactContactBadge);
    expect(OVERLAY_RENDER_ORDER.impactContactBadge).toBeLessThan(OVERLAY_RENDER_ORDER.aimArc);

    const terrain = makeFlatTerrain();
    const nearEdgeZone = makeOriginZone({
      center: { x: 112, z: 112 },
      radiusMeters: 24,
      lockLevel: 3,
      unitClass: 'mlrs',
    });

    const perim = buildOriginZonePerimeterPositions(nearEdgeZone, terrain);
    expect(perim.length).toBeGreaterThan(0);
    for (let i = 0; i < perim.length; i += 3) {
      expect(perim[i]!).toBeGreaterThanOrEqual(BATTLEFIELD_CONFIG.playableMinCoord);
      expect(perim[i]!).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.playableMaxCoord);
      expect(perim[i + 2]!).toBeGreaterThanOrEqual(BATTLEFIELD_CONFIG.playableMinCoord);
      expect(perim[i + 2]!).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.playableMaxCoord);
    }

    // Inward chevrons scale strictly 1 -> 2 -> 3 with lock level
    const chevL1 = buildOriginZoneChevronPositions(makeOriginZone({ lockLevel: 1 }), terrain);
    const chevL2 = buildOriginZoneChevronPositions(makeOriginZone({ lockLevel: 2 }), terrain);
    const chevL3 = buildOriginZoneChevronPositions(makeOriginZone({ lockLevel: 3 }), terrain);
    expect(chevL2.length).toBe(chevL1.length * 2);
    expect(chevL3.length).toBe(chevL1.length * 3);

    // Core ring present ONLY at L3
    expect(buildOriginZoneCoreRingPositions(makeOriginZone({ lockLevel: 1 }), terrain).length).toBe(0);
    expect(buildOriginZoneCoreRingPositions(makeOriginZone({ lockLevel: 2 }), terrain).length).toBe(0);
    expect(buildOriginZoneCoreRingPositions(makeOriginZone({ lockLevel: 3 }), terrain).length).toBeGreaterThan(0);
  });

  it('staggers colliding Origin Zone badges to an unobstructed rim quadrant when overlapping Impact Contacts or higher-priority zones', () => {
    const terrain = makeFlatTerrain();
    const zone = makeOriginZone({
      id: 'oz-mlrs',
      unitClass: 'mlrs',
      center: { x: 0, z: 60 },
      radiusMeters: 15,
      lockLevel: 3,
    });

    // Unobstructed -> stays at zone center
    const clearPlacement = computeOriginZoneBadgePosition(zone, []);
    expect(clearPlacement.staggered).toBe(false);
    expect(clearPlacement.position).toEqual({ x: 0, z: 60 });

    // Colliding Impact Contact right at (0, 60) -> staggers to unobstructed rim quadrant
    const staggeredPlacement = computeOriginZoneBadgePosition(zone, [{ x: 0, z: 60 }]);
    expect(staggeredPlacement.staggered).toBe(true);
    expect(Math.hypot(staggeredPlacement.position.x - 0, staggeredPlacement.position.z - 60)).toBeGreaterThan(10);

    // End-to-end overlay sync staggers colliding badge cleanly
    const overlay = createOriginZoneOverlay();
    const contact: ImpactContactIntel = {
      id: 'ic-1',
      position: { x: 0, y: 0, z: 60 },
      hitBand: 'heavy',
      ageTurns: 0,
      freshness: 'fresh',
      createdOnTurn: 1,
    };
    overlay.sync([zone], [contact], terrain);
    expect(overlay.getZoneCount()).toBe(1);
    const badges = overlay.getPlacedBadges();
    expect(badges).toHaveLength(1);
    expect(badges[0]!.label).toBe('MLRS · L3');
    expect(badges[0]!.staggered).toBe(true);
    overlay.dispose();
  });

  it('renders zero-fill friendly scoot-clearance ring centered on own lastFiredPosition (Cyan Exposed -> Mint hovered Lock Reset -> faded once cleared)', () => {
    const terrain = makeFlatTerrain();
    const exposedUnit = makeFriendlyUnit({
      lastFiredPosition: { x: -20, z: -70 },
      scootClearanceRadiusMeters: 15,
      lockResetCleared: false,
    });

    // 1. Exposed without clearing hover -> Cyan dashed ring
    const exposedState = resolveFriendlyClearanceRingState(exposedUnit, makeInteraction(), false);
    expect(exposedState.visible).toBe(true);
    expect(exposedState.isMintCleared).toBe(false);
    expect(exposedState.showLockResetLabel).toBe(false);

    // 2. Hovered Scoot destination clears lock -> Mint Green + Lock Reset ✓ label
    const hoveredClearState = resolveFriendlyClearanceRingState(
      exposedUnit,
      makeInteraction({
        mode: 'scoot',
        hoveredScootPath: {
          valid: true,
          waypoints: [
            { x: -20, y: 0, z: -70 },
            { x: -2, y: 0, z: -70 },
          ],
          costMeters: 18,
          remainingBudgetMeters: 12,
          clearsScootLock: true,
          commandPipCost: 1,
        },
      }),
      false,
    );
    expect(hoveredClearState.visible).toBe(true);
    expect(hoveredClearState.isMintCleared).toBe(true);
    expect(hoveredClearState.showLockResetLabel).toBe(true);

    // 3. Already cleared -> faded in Scoot mode, hidden in Aim mode
    const clearedUnit = makeFriendlyUnit({ lockResetCleared: true });
    const clearedScoot = resolveFriendlyClearanceRingState(clearedUnit, makeInteraction({ mode: 'scoot' }), false);
    expect(clearedScoot.visible).toBe(true);
    expect(clearedScoot.opacity).toBeLessThan(0.35);
    const clearedAim = resolveFriendlyClearanceRingState(clearedUnit, makeInteraction({ mode: 'aim' }), false);
    expect(clearedAim.visible).toBe(false);

    // 4. Ring geometry is strictly centered on lastFiredPosition with radius 15m and ZERO fill mesh
    const ringPos = buildFriendlyClearanceRingPositions({ x: -20, z: -70 }, 15, terrain);
    expect(ringPos.length).toBeGreaterThan(0);
    for (let i = 0; i < ringPos.length; i += 3) {
      const r = Math.hypot(ringPos[i]! - -20, ringPos[i + 2]! - -70);
      expect(r).toBeCloseTo(15, 3);
    }

    const scootOverlay = createScootOverlay();
    // Clearance ring group contains ONLY LineSegments + Sprite (strictly zero fill Mesh!)
    const fillMeshes = scootOverlay.clearanceRingGroup.children.filter(
      (c) => c.type === 'Mesh',
    );
    expect(fillMeshes).toHaveLength(0);
    scootOverlay.dispose();
  });
});
