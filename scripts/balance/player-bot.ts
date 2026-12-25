/**
 * The scripted scooting bots of the balance harness (issue #57), and the intel, aiming and
 * Scoot helpers that other bots can reuse. Bots are registered and documented in `bots.ts`.
 *
 * The bot sees only `FactionView(side)` and uses only the public `src/sim` seam
 * (`solveAimForTarget`, `previewAim`, `computeScootField`, `sampleScootPath`), so it plays
 * under the same Fog of War rules as a human.
 *
 * Every turn it fires at the freshest Battlefield Intel it holds (newest Impact Contact or
 * Origin Zone, else the Deployment Zone), preferring a loaded MLRS over the Howitzer. After
 * firing it may Scoot the firing Unit past its lock-reset ring, depending on the profile.
 *
 * Under Battery Command Pips (issue #111) that is `Fire + Scoot`, which spends both Pips. The
 * bots know one more thing, because the rules now demand it: a Command Pip they would otherwise
 * leave unspent goes on the Manual Reload of an empty rack. They still fire only as the first
 * action of a turn. So `always-scoot` reloads its MLRS only on a turn with nothing to fire, and
 * `never-scoot` reloads right after every Salvo.
 */

import {
  BALLISTICS_CONFIG,
  UNIT_PROFILES,
  fireActionPipCost,
  hasRadar,
  isArmed,
  type AimSolution,
  type FactionView,
  type FriendlyUnitView,
  type TurnCommand,
  type Vec2,
  type Vec3,
} from '../../src/contracts/sim';
import {
  computeScootField,
  previewAim,
  sampleScootPath,
  solveAimForTarget,
} from '../../src/sim';
import type { PlaytestBot } from './bots';
import type { Rng } from './rng';

export type ScootPolicy = 'never' | 'always' | 'half';

export const SCOOT_POLICIES: readonly ScootPolicy[] = ['never', 'always', 'half'];

const ELEVATIONS_DEG = [45, 55, 65, 35, 75] as const;

export interface TargetCandidate {
  readonly center: Vec2;
  readonly radiusMeters: number;
  readonly createdOnTurn: number;
  /** Lower ranks first among equally fresh intel. */
  readonly rank: number;
  /** An EM Origin Zone: it holds the Radar Truck. */
  readonly isEm: boolean;
}

export function sampleHeightBilinear(view: FactionView, x: number, z: number): number {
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

export function collectTargets(view: FactionView): TargetCandidate[] {
  const out: TargetCandidate[] = [];
  for (const c of view.intel.impactContacts) {
    out.push({
      center: { x: c.position.x, z: c.position.z },
      radiusMeters: 4,
      createdOnTurn: c.createdOnTurn,
      rank: 0,
      isEm: false,
    });
  }
  for (const oz of view.intel.originZones) {
    out.push({
      center: oz.center,
      radiusMeters: oz.radiusMeters,
      createdOnTurn: oz.createdOnTurn,
      rank: 1,
      isEm: hasRadar(oz.unitClass),
    });
  }
  const dz = view.intel.deploymentZone;
  if (dz) {
    out.push({ center: dz.center, radiusMeters: dz.radiusMeters, createdOnTurn: -1, rank: 2, isEm: false });
  }
  out.sort(
    (a, b) => b.createdOnTurn - a.createdOnTurn || a.rank - b.rank || a.radiusMeters - b.radiusMeters,
  );
  return out;
}

export function samplePointInDisc(view: FactionView, rng: Rng, center: Vec2, radius: number): Vec2 {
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
export function solveAim(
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

export function isSafeAim(view: FactionView, unit: FriendlyUnitView, aim: AimSolution): boolean {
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

/** Units that can fire right now with the Command Pips left, a loaded MLRS first. */
export function orderedShooters(view: FactionView): FriendlyUnitView[] {
  const ready = view.friendlyUnits.filter(
    (u) =>
      isArmed(u.unitClass) &&
      !u.destroyed &&
      !u.needsReload &&
      !u.fireActionSpent &&
      view.remainingCommandPips >= fireActionPipCost(u.unitClass),
  );
  return ready.sort((a, b) => (a.unitClass === 'mlrs' ? -1 : 0) - (b.unitClass === 'mlrs' ? -1 : 0));
}

/** The first safe shot at the first of `targets` (the freshest intel), by the first of `shooters` that has one. */
export function chooseShot(
  view: FactionView,
  rng: Rng,
  windCompensation: number,
  shooters: readonly FriendlyUnitView[] = orderedShooters(view),
  targets: readonly TargetCandidate[] = collectTargets(view),
): { unit: FriendlyUnitView; aim: AimSolution } | null {
  if (shooters.length === 0 || view.remainingCommandPips < 1) return null;
  for (const target of targets) {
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

/**
 * Picks a reachable Scoot destination past the unit's lock-reset ring, away from the rest of its
 * Battery. It reaches as far as the Movement Budget already bought plus one top-up, so the move
 * costs a Command Pip unless budget is left over. `bonusAt` adds to the score of a destination; the
 * rest of the score spans about 60 points.
 */
export function chooseScootDestination(
  view: FactionView,
  unit: FriendlyUnitView,
  rng: Rng,
  bonusAt: (destination: Vec2) => number = () => 0,
): Vec2 | null {
  if (unit.destroyed || unit.isPinned) return null;
  const field = computeScootField(view, unit.id);
  if (field.isPinned || field.reachBudgetMeters < 2) return null;
  const anchor = unit.lastFiredPosition ?? { x: unit.position.x, z: unit.position.z };
  const siblings = view.friendlyUnits.filter((u) => u.id !== unit.id && !u.destroyed);
  const n = field.gridCells;
  const cell = field.cellSizeMeters;
  const half = (n * cell) / 2;

  const scored: { dest: Vec2; score: number }[] = [];
  for (let iz = 4; iz < n - 4; iz += 1) {
    const z = -half + (iz + 0.5) * cell;
    if (Math.abs(z - unit.position.z) > field.reachBudgetMeters + cell) continue;
    for (let ix = 4; ix < n - 4; ix += 1) {
      const x = -half + (ix + 0.5) * cell;
      if (Math.abs(x - unit.position.x) > field.reachBudgetMeters + cell) continue;
      const cost = field.costGrid[iz * n + ix] ?? Number.POSITIVE_INFINITY;
      if (!(cost <= field.reachBudgetMeters)) continue;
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
      score += rng.next() * 6 + bonusAt({ x, z });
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

/** The Manual Reload of the first empty rack, when a Command Pip is left for it. */
export function reloadWithSparePip(view: FactionView): TurnCommand | null {
  if (view.remainingCommandPips < 1) return null;
  const empty = view.friendlyUnits.find((u) => !u.destroyed && u.needsReload);
  return empty ? { type: 'reload', unitId: empty.id } : null;
}

/** Fires at the freshest intel, then Scoots the firing Unit never, always or half of the time. */
export function createScootBot(scoot: ScootPolicy): PlaytestBot {
  return {
    name: `${scoot}-scoot`,
    description: `Fires at the freshest intel every turn and Scoots after firing: ${scoot}. Reloads only with a Command Pip it has left.`,
    start: ({ rng, windCompensation }) => ({
      nextCommand(view, done) {
        const last = done.at(-1);
        if (!last) {
          const shot = chooseShot(view, rng, windCompensation);
          if (shot) return { type: 'fire', unitId: shot.unit.id, aim: shot.aim };
        } else if (last.type === 'fire') {
          const wantsScoot = scoot === 'always' || (scoot === 'half' && rng.next() < 0.5);
          const unit = view.friendlyUnits.find((u) => u.id === last.unitId);
          const destination = wantsScoot && unit ? chooseScootDestination(view, unit, rng) : null;
          if (destination) return { type: 'move', unitId: last.unitId, destination };
        }
        return reloadWithSparePip(view) ?? { type: 'end_turn' };
      },
    }),
  };
}
