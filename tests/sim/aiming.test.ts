import { describe, expect, it } from 'vitest';
import {
  BATTLEFIELD_CONFIG,
  UNIT_PROFILES,
  type FactionView,
} from '../../src/contracts/sim';
import { createMatch, previewAim, solveAimForTarget } from '../../src/sim';

function createRidgeView(baseView: FactionView, ridgeZ: number, ridgeHeight: number, halfWidth: number): FactionView {
  const heights = new Float32Array(baseView.terrain.heights);
  const cols = BATTLEFIELD_CONFIG.gridVertices;
  const half = BATTLEFIELD_CONFIG.halfWorldSizeMeters;
  const cell = BATTLEFIELD_CONFIG.cellSizeMeters;

  for (let iz = 0; iz < cols; iz += 1) {
    const wz = -half + iz * cell;
    const dz = Math.abs(wz - ridgeZ);
    if (dz >= halfWidth) continue;
    const h = ridgeHeight * 0.5 * (1 + Math.cos((Math.PI * dz) / halfWidth));
    for (let ix = 0; ix < cols; ix += 1) {
      heights[iz * cols + ix] = h;
    }
  }

  return {
    ...baseView,
    terrain: {
      ...baseView.terrain,
      initialHeights: new Float32Array(heights),
      heights,
    },
  };
}

describe('solveAimForTarget and previewAim ClipRisk (public src/sim seam)', () => {
  it('solves compass azimuth and linear powerPct accurately across quadrants and elevation differences', () => {
    const view = createMatch({ seed: 34, flatTerrain: true }).getFactionView('player');
    const unit = view.friendlyUnits[0]!;
    const ux = unit.position.x;
    const uz = unit.position.z;

    // Known-good targets in multiple compass directions and heights relative to unit
    const targets = [
      { pos: { x: ux, y: 0, z: uz + 100 }, el: 45, expectedAz: 180 }, // 100 m South
      { pos: { x: ux + 80, y: 0, z: uz }, el: 45, expectedAz: 90 }, // 80 m East
      { pos: { x: ux - 60, y: 0, z: uz + 60 }, el: 68, expectedAz: 225 }, // SW high arc
      { pos: { x: ux + 40, y: 12, z: uz + 70 }, el: 50, expectedAz: Math.atan2(40, -70) * (180 / Math.PI) },
    ];

    for (const t of targets) {
      const solved = solveAimForTarget(view, unit.id, t.pos, t.el);
      expect(solved.reachable).toBe(true);
      const expectedAzNorm = ((t.expectedAz % 360) + 360) % 360;
      expect(solved.azimuthDeg).toBeCloseTo(expectedAzNorm, 3);
      expect(solved.powerPct).toBeGreaterThanOrEqual(0);
      expect(solved.powerPct).toBeLessThanOrEqual(100);

      // On flat ground targets (y === 0), feeding solved aim back into previewAim must land right on target
      if (t.pos.y === 0) {
        const preview = previewAim(view, unit.id, {
          azimuthDeg: solved.azimuthDeg,
          elevationDeg: t.el,
          powerPct: solved.powerPct,
        });
        expect(preview.outOfBounds).toBe(false);
        expect(preview.landingPoint).not.toBeNull();
        expect(preview.landingPoint!.x).toBeCloseTo(t.pos.x, 2);
        expect(preview.landingPoint!.z).toBeCloseTo(t.pos.z, 2);
      }
    }
  });

  it('reports reachable: false and clamps powerPct when target is too far, too close, or above launch ray', () => {
    const view = createMatch({ seed: 34, flatTerrain: true }).getFactionView('player');
    const unit = view.friendlyUnits[0]!;
    const ux = unit.position.x;
    const uz = unit.position.z;

    // Too far (> 336m flat max range)
    const tooFar = solveAimForTarget(view, unit.id, { x: ux, y: 0, z: uz + 480 }, 45);
    expect(tooFar.reachable).toBe(false);
    expect(tooFar.powerPct).toBe(100);
    expect(tooFar.azimuthDeg).toBeCloseTo(180, 4);

    // Too close for min muzzle speed (20 m/s at 45° -> 20 m flat min range)
    const tooClose = solveAimForTarget(view, unit.id, { x: ux, y: 0, z: uz + 6 }, 45);
    expect(tooClose.reachable).toBe(false);
    expect(tooClose.powerPct).toBe(0);

    // Above launch ray: 10 m away horizontally, 30 m higher vertically at 25° elevation
    const tooSteep = solveAimForTarget(view, unit.id, { x: ux, y: 30, z: uz + 10 }, 25);
    expect(tooSteep.reachable).toBe(false);
    expect(tooSteep.powerPct).toBe(100);
  });

  it('flags ClipRisk terrain_clip when a low arc clips an intervening ridge, and clears when bent to a high arc', () => {
    const flatView = createMatch({ seed: 34, flatTerrain: true }).getFactionView('player');
    const unit = flatView.friendlyUnits[0]!; // at (0, 0, -80)

    // 26 m tall ridge centered at z = -30 (50 m south of unit)
    const ridgeView = createRidgeView(flatView, -30, 26, 20);

    // Low 25° arc aimed south at 60% power slams straight into the ridge while ascending/early
    const lowPreview = previewAim(ridgeView, unit.id, {
      azimuthDeg: 180,
      elevationDeg: 25,
      powerPct: 60,
    });
    expect(lowPreview.clipRisk.hasRisk).toBe(true);
    expect(lowPreview.clipRisk.terrainClip).toBe(true);
    expect(lowPreview.clipRisk.reason).toBe('terrain_clip');
    expect(lowPreview.clipRisk.clipPoint).not.toBeNull();
    expect(lowPreview.landingPoint).not.toBeNull();

    // High 68° arc aimed south clears the 26 m ridge cleanly and lands in the valley beyond
    const highSolved = solveAimForTarget(
      ridgeView,
      unit.id,
      { x: unit.position.x, y: 0, z: 40 },
      68,
    );
    expect(highSolved.reachable).toBe(true);
    const highPreview = previewAim(ridgeView, unit.id, {
      azimuthDeg: highSolved.azimuthDeg,
      elevationDeg: 68,
      powerPct: highSolved.powerPct,
    });
    expect(highPreview.clipRisk.hasRisk).toBe(false);
    expect(highPreview.clipRisk.terrainClip).toBe(false);
    expect(highPreview.clipRisk.reason).toBe('none');
    expect(highPreview.landingPoint!.z).toBeCloseTo(40, 1);
  });

  it('flags friendly_splash on self/friendly Splash danger and combined both when clipping a ridge near self, with zero false positives on clean flat-ground shots', () => {
    const flatView = createMatch({ seed: 34, flatTerrain: true }).getFactionView('player');
    const unit = flatView.friendlyUnits[0]!; // Howitzer at (0, 0, -80), splash radius 14 m

    // Clean flat-ground shot at low elevation & min power (20 m/s, 15° -> range ~10 m? Wait: 400*sin(30)/20 = 10 m -> inside 14m splash!)
    // Clean flat-ground shot at 15° and 30% power (speed = 38.6 m/s -> range = 37.2 m > 14 m) must have NO risk
    const cleanLow = previewAim(flatView, unit.id, {
      azimuthDeg: 180,
      elevationDeg: 15,
      powerPct: 30,
    });
    expect(cleanLow.clipRisk.hasRisk).toBe(false);
    expect(cleanLow.clipRisk.reason).toBe('none');

    // Very high angle (80°) at 0% power lands ~6.8 m away -> inside Howitzer 14 m Splash radius
    const selfSplash = previewAim(flatView, unit.id, {
      azimuthDeg: 180,
      elevationDeg: 80,
      powerPct: 0,
    });
    expect(selfSplash.landingPoint).not.toBeNull();
    const dist = Math.hypot(
      selfSplash.landingPoint!.x - unit.position.x,
      selfSplash.landingPoint!.z - unit.position.z,
    );
    expect(dist).toBeLessThan(UNIT_PROFILES.howitzer.splashRadiusMeters);
    expect(selfSplash.clipRisk.hasRisk).toBe(true);
    expect(selfSplash.clipRisk.friendlySplash).toBe(true);
    expect(selfSplash.clipRisk.terrainClip).toBe(false);
    expect(selfSplash.clipRisk.reason).toBe('friendly_splash');

    // Ridge immediately 8 m in front of unit causes BOTH terrain_clip AND friendly_splash
    const wallView = createRidgeView(flatView, -68, 22, 10);
    const wallClip = previewAim(wallView, unit.id, {
      azimuthDeg: 180,
      elevationDeg: 20,
      powerPct: 55,
    });
    expect(wallClip.clipRisk.hasRisk).toBe(true);
    expect(wallClip.clipRisk.terrainClip).toBe(true);
    expect(wallClip.clipRisk.friendlySplash).toBe(true);
    expect(wallClip.clipRisk.reason).toBe('both');
  });
});
