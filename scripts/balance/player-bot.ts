/**
 * Scripted player profiles for the balance harness (issue #57).
 *
 * The bot sees only `FactionView(side)` and uses only the public `src/sim` seam
 * (`solveAimForTarget`, `previewAim`, `computeScootField`, `sampleScootPath`), so it plays
 * under the same Fog of War rules as a human.
 *
 * Every turn it fires at the freshest Battlefield Intel it holds (newest Impact Contact or
 * Origin Zone, else the Deployment Zone), preferring a ready MLRS over the Howitzer. After
 * firing it may Scoot the firing Unit past its lock-reset ring, depending on the profile.
 */

import {
  BALLISTICS_CONFIG,
  UNIT_PROFILES,
  type AimSolution,
  type FactionSide,
  type FactionView,
  type FriendlyUnitView,
  type MatchEngine,
  type Vec2,
  type Vec3,
} from '../../src/contracts/sim';
import {
  computeScootField,
  previewAim,
  sampleScootPath,
  solveAimForTarget,
} from '../../src/sim';
import type { Rng } from './rng';

export type ScootPolicy = 'never' | 'always' | 'half';

export interface PlayerProfile {
  /** Stable label used in reports, e.g. `always-scoot+wind`. */
  readonly name: string;
  readonly scoot: ScootPolicy;
  /** Fraction of the current wind the bot corrects for when aiming (0 = ignores wind). */
  readonly windCompensation: number;
}

export const SCOOT_POLICIES: readonly ScootPolicy[] = ['never', 'always', 'half'];

/** Wind correction used by the `+wind` profiles; matches the Standard AI's 0.85 factor. */
export const PLAYER_WIND_COMPENSATION = 0.85;

export function makeProfile(scoot: ScootPolicy, windCompensated: boolean): PlayerProfile {
  return {
    name: `${scoot}-scoot${windCompensated ? '+wind' : ''}`,
    scoot,
    windCompensation: windCompensated ? PLAYER_WIND_COMPENSATION : 0,
  };
}

export interface PlayerTurnReport {
  /** True when the bot dispatched a Fire Action this turn. */
  readonly fired: boolean;
  /** True when the bot moved the firing Unit after firing. */
  readonly scooted: boolean;
  /** True when that Scoot cleared the lock-reset ring. */
  readonly clearedLock: boolean;
}

const ELEVATIONS_DEG = [45, 55, 65, 35, 75] as const;

interface TargetCandidate {
  readonly center: Vec2;
  readonly radiusMeters: number;
  readonly createdOnTurn: number;
  /** Lower ranks first among equally fresh intel. */
  readonly rank: number;
}

function sampleHeightBilinear(view: FactionView, x: number, z: number): number {
  const t = view.terrain;
  const n = t.gridVertices;
  const half = t.worldSizeMeters / 2;
  const fx = Math.max(0, Math.min(n - 1.000001, (x + half) / t.cellSizeMeters));
  const fz = Math.max(0, Math.min(n - 1.000001, (z + half) / t.cellSizeMeters));
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const u = fx - ix;
  const v = fz - iz;
  const h = t.heights;
  const h00 = h[iz * n + ix] ?? 0;
  const h10 = h[iz * n + ix + 1] ?? 0;
  const h01 = h[(iz + 1) * n + ix] ?? 0;
  const h11 = h[(iz + 1) * n + ix + 1] ?? 0;
  return (h00 * (1 - u) + h10 * u) * (1 - v) + (h01 * (1 - u) + h11 * u) * v;
}

function collectTargets(view: FactionView): TargetCandidate[] {
  const out: TargetCandidate[] = [];
  for (const c of view.intel.impactContacts) {
    out.push({
      center: { x: c.position.x, z: c.position.z },
      radiusMeters: 4,
      createdOnTurn: c.createdOnTurn,
      rank: 0,
    });
  }
  for (const oz of view.intel.originZones) {
    out.push({
      center: oz.center,
      radiusMeters: oz.radiusMeters,
      createdOnTurn: oz.createdOnTurn,
      rank: 1,
    });
  }
  const dz = view.intel.deploymentZone;
  if (dz) {
    out.push({ center: dz.center, radiusMeters: dz.radiusMeters, createdOnTurn: -1, rank: 2 });
  }
  out.sort(
    (a, b) => b.createdOnTurn - a.createdOnTurn || a.rank - b.rank || a.radiusMeters - b.radiusMeters,
  );
  return out;
}

function samplePointInDisc(view: FactionView, rng: Rng, center: Vec2, radius: number): Vec2 {
  const r = radius * Math.sqrt(rng.next());
  const a = rng.next() * Math.PI * 2;
  const lo = view.terrain.playableMinCoord + 1;
  const hi = view.terrain.playableMaxCoord - 1;
  return {
    x: Math.max(lo, Math.min(hi, center.x + Math.cos(a) * r)),
    z: Math.max(lo, Math.min(hi, center.z + Math.sin(a) * r)),
  };
}

/**
 * Wind-compensated aim using only the public zero-wind `solveAimForTarget` seam:
 * iteratively shifts a virtual aim point upwind by `0.5 * a * t^2`.
 */
function solveAim(
  view: FactionView,
  unit: FriendlyUnitView,
  target: Vec3,
  elevationDeg: number,
  windCompensation: number,
): AimSolution | null {
  const profile = UNIT_PROFILES[unit.unitClass];
  const ax = view.wind.x * profile.windSensitivity * windCompensation;
  const az = view.wind.z * profile.windSensitivity * windCompensation;
  const g = BALLISTICS_CONFIG.gravityMetersPerSecSq;
  const elRad = (elevationDeg * Math.PI) / 180;
  const originY = sampleHeightBilinear(view, unit.position.x, unit.position.z);
  const dy = target.y - originY;

  let virtual: Vec3 = target;
  let solved = solveAimForTarget(view, unit.id, virtual, elevationDeg);
  const iterations = windCompensation > 0 ? 6 : 0;
  for (let i = 0; i < iterations; i += 1) {
    const span = profile.maxMuzzleSpeedMetersPerSec - profile.minMuzzleSpeedMetersPerSec;
    const speed = profile.minMuzzleSpeedMetersPerSec + (solved.powerPct / 100) * span;
    const vy = speed * Math.sin(elRad);
    const disc = vy * vy - 2 * g * dy;
    if (disc < 0) return null;
    const t = (vy + Math.sqrt(disc)) / g;
    virtual = { x: target.x - 0.5 * ax * t * t, y: target.y, z: target.z - 0.5 * az * t * t };
    solved = solveAimForTarget(view, unit.id, virtual, elevationDeg);
  }
  if (!solved.reachable) return null;
  return { azimuthDeg: solved.azimuthDeg, elevationDeg, powerPct: solved.powerPct };
}

function isSafeAim(view: FactionView, unit: FriendlyUnitView, aim: AimSolution): boolean {
  const preview = previewAim(view, unit.id, aim);
  if (preview.outOfBounds || preview.landingPoint === null || preview.clipRisk.hasRisk) {
    return false;
  }
  // Keep a margin beyond Splash for wind drift and MLRS dispersion around friendlies.
  const margin = UNIT_PROFILES[unit.unitClass].splashRadiusMeters + 8;
  return view.friendlyUnits.every(
    (f) =>
      f.destroyed ||
      Math.hypot(preview.landingPoint!.x - f.position.x, preview.landingPoint!.z - f.position.z) >
        margin,
  );
}

function orderedShooters(view: FactionView): FriendlyUnitView[] {
  const ready = view.friendlyUnits.filter(
    (u) => !u.destroyed && u.reloadCooldownTurns === 0 && !u.fireActionSpent,
  );
  return ready.sort((a, b) => (a.unitClass === 'mlrs' ? -1 : 0) - (b.unitClass === 'mlrs' ? -1 : 0));
}

function chooseShot(
  view: FactionView,
  rng: Rng,
  windCompensation: number,
): { unit: FriendlyUnitView; aim: AimSolution } | null {
  const shooters = orderedShooters(view);
  if (shooters.length === 0) return null;
  for (const target of collectTargets(view)) {
    const point = samplePointInDisc(view, rng, target.center, target.radiusMeters);
    const target3: Vec3 = { x: point.x, y: sampleHeightBilinear(view, point.x, point.z), z: point.z };
    for (const unit of shooters) {
      for (const el of ELEVATIONS_DEG) {
        const aim = solveAim(view, unit, target3, el, windCompensation);
        if (aim && isSafeAim(view, unit, aim)) return { unit, aim };
      }
    }
  }
  return null;
}

/** Picks a reachable Scoot destination past the unit's lock-reset ring, away from the rest of its Battery. */
function chooseScootDestination(view: FactionView, unit: FriendlyUnitView, rng: Rng): Vec2 | null {
  if (unit.destroyed || unit.isPinned || unit.remainingBudgetMeters < 2) return null;
  const field = computeScootField(view, unit.id);
  if (field.isPinned) return null;
  const anchor = unit.lastFiredPosition ?? { x: unit.position.x, z: unit.position.z };
  const siblings = view.friendlyUnits.filter((u) => u.id !== unit.id && !u.destroyed);
  const n = field.gridCells;
  const cell = field.cellSizeMeters;
  const half = (n * cell) / 2;

  const scored: { dest: Vec2; score: number }[] = [];
  for (let iz = 4; iz < n - 4; iz += 1) {
    const z = -half + (iz + 0.5) * cell;
    if (Math.abs(z - unit.position.z) > field.remainingBudgetMeters + cell) continue;
    for (let ix = 4; ix < n - 4; ix += 1) {
      const x = -half + (ix + 0.5) * cell;
      if (Math.abs(x - unit.position.x) > field.remainingBudgetMeters + cell) continue;
      const cost = field.costGrid[iz * n + ix] ?? Number.POSITIVE_INFINITY;
      if (!(cost <= field.remainingBudgetMeters)) continue;
      const fromAnchor = Math.hypot(x - anchor.x, z - anchor.z);
      if (fromAnchor < unit.scootClearanceRadiusMeters + 0.5) continue;
      let score = Math.min(10, fromAnchor - unit.scootClearanceRadiusMeters);
      if (field.roughMask[iz * n + ix] === 1) score -= 15;
      if (siblings.length > 0) {
        const d = Math.min(
          ...siblings.map((u) => Math.hypot(x - u.position.x, z - u.position.z)),
        );
        score += d < 30 ? (d - 30) * 2 : Math.min(10, (d - 30) * 0.3);
      }
      score += rng.next() * 6;
      scored.push({ dest: { x, z }, score });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  for (const candidate of scored.slice(0, 8)) {
    const sample = sampleScootPath(field, candidate.dest);
    if (sample.valid && sample.clearsScootLock) return candidate.dest;
  }
  return null;
}

/**
 * Plays one full player turn (fire, optional Scoot, end turn). The caller guarantees it is
 * the player's turn and the match is not over.
 */
export function playPlayerTurn(
  engine: MatchEngine,
  profile: PlayerProfile,
  rng: Rng,
  side: FactionSide = 'north',
): PlayerTurnReport {
  let fired = false;
  let scooted = false;
  let clearedLock = false;

  const view = engine.getFactionView(side);
  const shot = chooseShot(view, rng, profile.windCompensation);
  if (shot) {
    const res = engine.dispatch(side, { type: 'fire', unitId: shot.unit.id, aim: shot.aim });
    fired = res.ok;
    if (res.ok && engine.isMatchOver() === null) {
      const wantsScoot =
        profile.scoot === 'always' || (profile.scoot === 'half' && rng.next() < 0.5);
      if (wantsScoot) {
        const unit = res.view.friendlyUnits.find((u) => u.id === shot.unit.id);
        const dest = unit ? chooseScootDestination(res.view, unit, rng) : null;
        if (dest) {
          const moveRes = engine.dispatch(side, {
            type: 'move',
            unitId: shot.unit.id,
            destination: dest,
          });
          if (moveRes.ok) {
            scooted = true;
            clearedLock =
              moveRes.view.friendlyUnits.find((u) => u.id === shot.unit.id)?.lockResetCleared ?? false;
          }
        }
      }
    }
  }

  if (engine.isMatchOver() === null) {
    const end = engine.dispatch(side, { type: 'end_turn' });
    if (!end.ok) throw new Error(`end_turn rejected: ${end.code} ${end.message}`);
  }
  return { fired, scooted, clearedLock };
}
