import {
  COUNTER_BATTERY_CONFIG,
  hasRadar,
  type FactionSide,
  type FactionView,
  type RadarCover,
  type RadarMaskingReadout,
  type UnitId,
  type Vec2,
} from '../contracts/sim';
import { chaffMultiplierAt, isInsideChaff } from './chaff';
import { HALF_WORLD, isWithinWorldBounds, sampleHeight } from './terrain';

/** First sample along a ray, and how much further each next one is. Near ground hides the most. */
const RAY_FIRST_STEP_METERS = 2;
const RAY_STEP_GROWTH = 1.18;
const RAY_MAX_METERS = HALF_WORLD * 2;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Mean elevation angle, in degrees, of the terrain horizon as seen from muzzle height at `(x, z)`
 * across a fan towards the half opposing `side` (North looks to `+Z`, South to `-Z`). Terrain at or
 * below the muzzle counts as 0, so falling ground never cancels out a ridge beside it.
 *
 * It reads the current heightmap and nothing about any Unit, so asking about a spot can tell a side
 * nothing it does not already see (ADR-0001).
 */
export function computeForwardHorizonDeg(
  heights: Float32Array,
  x: number,
  z: number,
  side: FactionSide,
): number {
  const cfg = COUNTER_BATTERY_CONFIG;
  const muzzleY = sampleHeight(heights, x, z) + cfg.ridgeMaskingMuzzleHeightMeters;
  const forwardZ = side === 'north' ? 1 : -1;
  const rays = Math.max(1, Math.round(cfg.ridgeMaskingFanRays));
  let sumDeg = 0;
  for (let i = 0; i < rays; i += 1) {
    const offset = rays === 1 ? 0 : (2 * i) / (rays - 1) - 1;
    const angle = offset * cfg.ridgeMaskingFanHalfAngleDeg * DEG_TO_RAD;
    const dirX = Math.sin(angle);
    const dirZ = Math.cos(angle) * forwardZ;
    let steepest = 0;
    for (let d = RAY_FIRST_STEP_METERS; d <= RAY_MAX_METERS; d *= RAY_STEP_GROWTH) {
      const px = x + dirX * d;
      const pz = z + dirZ * d;
      if (!isWithinWorldBounds(px, pz)) break;
      const slope = (sampleHeight(heights, px, pz) - muzzleY) / d;
      if (slope > steepest) steepest = slope;
    }
    sumDeg += Math.atan(steepest) * RAD_TO_DEG;
  }
  return sumDeg / rays;
}

/** Origin Zone multiplier for a forward horizon this high: 1 on open ground, never less. */
export function ridgeMultiplierAt(horizonDeg: number): number {
  const cfg = COUNTER_BATTERY_CONFIG;
  const span = Math.max(1e-6, cfg.ridgeMaskingFullHorizonDeg - cfg.ridgeMaskingMinHorizonDeg);
  const t = Math.max(0, Math.min(1, (horizonDeg - cfg.ridgeMaskingMinHorizonDeg) / span));
  return 1 + Math.max(0, cfg.ridgeMaskingMaxMultiplier - 1) * t * t * (3 - 2 * t);
}

/** Radar Masking multiplier (`ridgeMult`) of a Unit of `side` standing at `(x, z)`. */
export function computeRidgeMultiplier(
  heights: Float32Array,
  x: number,
  z: number,
  side: FactionSide,
): number {
  return ridgeMultiplierAt(computeForwardHorizonDeg(heights, x, z, side));
}

/**
 * Whether the viewer can tell that the opposing radar runs in High-Gain Mode this turn: it holds the
 * Fresh EM Origin Zone that the Overclock gave away.
 */
export function seesOpposingOverclock(view: FactionView): boolean {
  return view.intel.originZones.some((z) => hasRadar(z.unitClass) && z.ageTurns === 0);
}

function coverOf(multiplier: number): RadarCover {
  const cfg = COUNTER_BATTERY_CONFIG;
  if (multiplier >= cfg.ridgeMaskingMaskedMultiplier) return 'masked';
  return multiplier >= cfg.ridgeMaskingPartialMultiplier ? 'partial' : 'exposed';
}

export function readRadarMaskingImpl(
  view: FactionView,
  unitId: UnitId,
  at?: Vec2,
): RadarMaskingReadout | null {
  const unit = view.friendlyUnits.find((u) => u.id === unitId);
  if (!unit || unit.destroyed) return null;
  const { x, z } = at ?? unit.position;
  const multiplier = computeRidgeMultiplier(view.terrain.heights, x, z, unit.side);
  const defeatedByOverclock = seesOpposingOverclock(view);
  const chaff = chaffMultiplierAt(view.chaffClouds, { x, z });
  // Against an opponent on Acoustic Fallback part of the shared cap is already used up.
  const fallback = view.opposingUnits.some(
    (u) => hasRadar(u.unitClass) && u.visibility !== 'destroyed',
  )
    ? 1
    : COUNTER_BATTERY_CONFIG.acousticFallbackMultiplier;
  const widening = fallback * (defeatedByOverclock ? 1 : multiplier) * chaff;
  return {
    cover: coverOf(multiplier),
    multiplier,
    defeatedByOverclock,
    inChaff: isInsideChaff(view.chaffClouds, { x, z }),
    totalMultiplier:
      Math.min(COUNTER_BATTERY_CONFIG.maxOriginZoneWideningMultiplier, widening) / fallback,
  };
}
