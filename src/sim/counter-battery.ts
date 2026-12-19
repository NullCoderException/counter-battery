import {
  BATTLEFIELD_CONFIG,
  COUNTER_BATTERY_CONFIG,
  UNIT_PROFILES,
  type CounterBatteryLockLevel,
  type DeploymentZoneClearedEvent,
  type FactionSide,
  type IntelId,
  type OriginZoneIntel,
  type OriginZonePlottedEvent,
  type UnitClass,
  type Vec2,
} from '../contracts/sim';
import { recordIssuedOriginZone } from './history';
import type { Prng } from './prng';
import type {
  InternalMatchState,
  InternalOriginZone,
  InternalUnit,
} from './snapshot';

const PLAYABLE_MIN = BATTLEFIELD_CONFIG.playableMinCoord;
const PLAYABLE_MAX = BATTLEFIELD_CONFIG.playableMaxCoord;
const CLEARANCE_EPS = 1e-5;
/** Maximum offset fraction of Origin Zone radius so the true firing coordinate is strictly interior. */
const ORIGIN_ZONE_MAX_OFFSET_FRACTION = 0.85;

function oppositeSide(side: FactionSide): FactionSide {
  return side === 'player' ? 'ai' : 'player';
}

function computeOriginZoneFreshness(ageTurns: number): OriginZoneIntel['freshness'] {
  if (ageTurns <= COUNTER_BATTERY_CONFIG.intelFreshMaxAgeTurns) return 'fresh';
  if (ageTurns <= COUNTER_BATTERY_CONFIG.intelAgingMaxAgeTurns) return 'aging';
  return 'stale';
}

function clampPlayable(coord: number): number {
  return Math.max(PLAYABLE_MIN, Math.min(PLAYABLE_MAX, coord));
}

/**
 * Computes the effective Origin Zone radius (meters) for a Unit class and Lock level
 * from centralized tunable constants (`36 m` Howitzer / `15 m` MLRS, `100% -> 65% -> 40%`,
 * floored at `6 m`).
 */
export function computeOriginZoneRadiusMeters(
  unitClass: UnitClass,
  lockLevel: CounterBatteryLockLevel,
): number {
  const base = COUNTER_BATTERY_CONFIG.originZoneBaseRadiusMeters[unitClass];
  const mult = COUNTER_BATTERY_CONFIG.lockLevelRadiusMultiplier[lockLevel];
  return Math.max(COUNTER_BATTERY_CONFIG.originZoneMinRadiusMeters, base * mult);
}

/**
 * Evaluates spatial-only Counter-Battery Lock progression for a Unit firing from `(unit.x, unit.z)`
 * relative to its previous firing coordinate (`unit.lastFiredPosition`).
 *
 * - First shot ever (`lastFiredPosition === null`): stays at `L1`.
 * - Subsequent shot from `>= 50%` of single-turn Movement Budget (`9 m` Howitzer / `14 m` MLRS)
 *   away from `lastFiredPosition`: resets spatially to `L1`.
 * - Subsequent shot from `< 50%` clearance distance: escalates `L1 -> L2 -> L3` (capped at `L3`).
 * - Sitting idle across turns never resets lock.
 */
export function resolveNextCounterBatteryLockLevel(
  unit: InternalUnit,
): CounterBatteryLockLevel {
  if (unit.lastFiredPosition === null) {
    return 1;
  }
  const clearanceDist = UNIT_PROFILES[unit.unitClass].scootClearanceDistanceMeters;
  const dist = Math.hypot(
    unit.x - unit.lastFiredPosition.x,
    unit.z - unit.lastFiredPosition.z,
  );
  if (dist >= clearanceDist - CLEARANCE_EPS) {
    return 1;
  }
  if (unit.counterBatteryLockLevel === 1) return 2;
  return 3;
}

/**
 * Deterministically samples a playable-clamped circular Origin Zone center via `sfc32`
 * that strictly contains the true launch coordinate `origin` (`dist < radiusMeters`).
 */
export function sampleOriginZoneCenter(
  origin: Vec2,
  radiusMeters: number,
  prng: Prng,
): Vec2 {
  const maxOffset = Math.max(0, radiusMeters * ORIGIN_ZONE_MAX_OFFSET_FRACTION);
  const angle = prng.next() * Math.PI * 2;
  const dist = Math.sqrt(prng.next()) * maxOffset;

  const cx = clampPlayable(origin.x + Math.cos(angle) * dist);
  const cz = clampPlayable(origin.z + Math.sin(angle) * dist);

  // Because `origin` lies inside playable bounds, clamping toward `[-120, +120]`
  // only reduces or preserves distance to `origin`, guaranteeing strict containment.
  const actualDist = Math.hypot(cx - origin.x, cz - origin.z);
  if (actualDist >= radiusMeters - 1e-3) {
    return {
      x: clampPlayable(origin.x),
      z: clampPlayable(origin.z),
    };
  }

  return { x: cx, z: cz };
}

export function projectOriginZone(internal: InternalOriginZone): OriginZoneIntel {
  return {
    id: internal.id,
    sourceUnitId: internal.sourceUnitId,
    unitClass: internal.unitClass,
    center: { x: internal.center.x, z: internal.center.z },
    radiusMeters: internal.radiusMeters,
    lockLevel: internal.lockLevel,
    ageTurns: internal.ageTurns,
    freshness: computeOriginZoneFreshness(internal.ageTurns),
    createdOnTurn: internal.createdOnTurn,
  };
}

export interface RecordedOriginZoneOutcome {
  readonly observerSide: FactionSide;
  readonly plottedEvent: OriginZonePlottedEvent | null;
  readonly deploymentClearedEvent: DeploymentZoneClearedEvent | null;
}

/**
 * Updates `unit`'s Counter-Battery Lock level and `lastFiredPosition`, plots a fresh
 * randomly offset Origin Zone on `oppositeSide(unit.side)`, replaces that Unit's prior
 * Origin Zone, and immediately clears the opposing Turn 1 Deployment Zone on first contact.
 *
 * Strictly emits timeline events ONLY when `observerSide === viewerSide` so the active
 * shooter never sees the opponent's randomly offset Origin Zone (ADR-0002).
 */
export function recordFireOriginZone(
  state: InternalMatchState,
  unit: InternalUnit,
  viewerSide: FactionSide,
  eventTimeSec: number,
): RecordedOriginZoneOutcome {
  const nextLock = resolveNextCounterBatteryLockLevel(unit);
  unit.counterBatteryLockLevel = nextLock;
  unit.lastFiredPosition = { x: unit.x, z: unit.z };

  const observerSide = oppositeSide(unit.side);
  const radiusMeters = computeOriginZoneRadiusMeters(unit.unitClass, nextLock);
  const center = sampleOriginZoneCenter({ x: unit.x, z: unit.z }, radiusMeters, state.prng);

  const existingZones = state.originZones[observerSide];
  const prevIdx = existingZones.findIndex((z) => z.sourceUnitId === unit.id);
  let replacedOriginZoneId: IntelId | null = null;
  if (prevIdx !== -1) {
    replacedOriginZoneId = existingZones[prevIdx]!.id;
    existingZones.splice(prevIdx, 1);
  }

  const id: IntelId = `oz-${state.turnNumber}-${state.nextIntelSeq}`;
  state.nextIntelSeq += 1;

  const internal: InternalOriginZone = {
    id,
    sourceUnitId: unit.id,
    unitClass: unit.unitClass,
    center,
    radiusMeters,
    lockLevel: nextLock,
    createdOnTurn: state.turnNumber,
    ageTurns: 0,
  };
  existingZones.push(internal);
  recordIssuedOriginZone(state, observerSide, projectOriginZone(internal));

  let deploymentClearedEvent: DeploymentZoneClearedEvent | null = null;
  const existingDeploy = state.deploymentZones[observerSide];
  if (existingDeploy !== null) {
    state.deploymentZones[observerSide] = null;
    if (observerSide === viewerSide) {
      deploymentClearedEvent = {
        type: 'deployment_zone_cleared',
        timeSec: eventTimeSec,
        deploymentZoneId: existingDeploy.id,
      };
    }
  }

  const plottedEvent: OriginZonePlottedEvent | null =
    observerSide === viewerSide
      ? {
          type: 'origin_zone_plotted',
          timeSec: eventTimeSec,
          intel: projectOriginZone(internal),
          replacedOriginZoneId,
        }
      : null;

  return {
    observerSide,
    plottedEvent,
    deploymentClearedEvent,
  };
}

/**
 * Clears any active Origin Zone plotted for `destroyedUnit` on the opposing side immediately
 * upon destruction. Returns the cleared Origin Zone ID strictly when `observerSide === viewerSide`.
 */
export function clearOriginZoneForDestroyedUnit(
  state: InternalMatchState,
  destroyedUnit: InternalUnit,
  viewerSide: FactionSide,
): IntelId | null {
  const observerSide = oppositeSide(destroyedUnit.side);
  const zones = state.originZones[observerSide];
  const idx = zones.findIndex((z) => z.sourceUnitId === destroyedUnit.id);
  if (idx === -1) return null;

  const removed = zones.splice(idx, 1)[0]!;
  return observerSide === viewerSide ? removed.id : null;
}

/**
 * Ages opposing Origin Zones by 1 opposing turn at the end of `endedSide`'s turn.
 * Skips zones freshly plotted during `endedSide`'s current turn (`createdOnTurn === state.turnNumber`)
 * so newly plotted Origin Zones begin at `ageTurns = 0` (Fresh) on the observer's next turn.
 * Origin Zones never auto-expire; they persist dimmed at Stale (`3+`) until replaced or cleared.
 */
export function ageObserverOriginZonesOnOpposingTurnEnd(
  state: InternalMatchState,
  endedSide: FactionSide,
): void {
  const observerSide = oppositeSide(endedSide);
  for (const zone of state.originZones[observerSide]) {
    if (zone.createdOnTurn < state.turnNumber) {
      zone.ageTurns += 1;
    }
  }
}
