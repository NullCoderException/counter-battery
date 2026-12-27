import {
  BATTLEFIELD_CONFIG,
  COUNTER_BATTERY_CONFIG,
  UNIT_PROFILES,
  hasRadar,
  type CounterBatteryLockLevel,
  type DeploymentZoneClearedEvent,
  type FactionSide,
  type IntelId,
  type OriginZoneIntel,
  type OriginZonePlottedEvent,
  type Vec2,
} from '../contracts/sim';
import { chaffMultiplierAt } from './chaff';
import { recordIssuedOriginZone } from './history';
import { computeOriginZoneRadiusMeters, overclockMultiplierAt } from './origin-zone-radius';
import type { Prng } from './prng';
import { computeRidgeMultiplier } from './radar-masking';
import { computePlayableMeanElevation, sampleHeight } from './terrain';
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
  return side === 'north' ? 'south' : 'north';
}

function computeOriginZoneFreshness(ageTurns: number): OriginZoneIntel['freshness'] {
  if (ageTurns <= COUNTER_BATTERY_CONFIG.intelFreshMaxAgeTurns) return 'fresh';
  if (ageTurns <= COUNTER_BATTERY_CONFIG.intelAgingMaxAgeTurns) return 'aging';
  return 'stale';
}

function clampPlayable(coord: number): number {
  return Math.max(PLAYABLE_MIN, Math.min(PLAYABLE_MAX, coord));
}

export function hasLivingRadar(state: InternalMatchState, side: FactionSide): boolean {
  return state.units.some((u) => u.side === side && u.hp > 0 && hasRadar(u.unitClass));
}

/** Multiplier of `side`'s running Overclock, from where its truck stands right now; `null` without one. */
function activeOverclockMultiplier(state: InternalMatchState, side: FactionSide): number | null {
  const truck = state.units.find((u) => u.side === side && u.hp > 0 && u.overclocked);
  if (!truck) return null;
  return overclockMultiplierAt(
    sampleHeight(state.heights, truck.x, truck.z) -
      computePlayableMeanElevation(state.initialHeights),
  );
}

/**
 * Evaluates spatial-only Counter-Battery Lock progression for a Unit firing from `(unit.x, unit.z)`
 * relative to its previous firing coordinate (`unit.lastFiredPosition`). An Overclock counts as the
 * Radar Truck's shot, with its own 18 m clearance.
 *
 * - First shot ever (`lastFiredPosition === null`): stays at `L1`.
 * - Subsequent shot from `>= 50%` of single-turn Movement Budget (`9 m` Howitzer / `14 m` MLRS / `18 m` Radar Truck)
 *   away from `lastFiredPosition`: resets spatially to `L1`.
 * - Subsequent shot from `< 50%` clearance distance: escalates `L1 -> L2 -> L3` (capped at `L3`),
 *   at most once per Unit per turn unless `COUNTER_BATTERY_CONFIG.sameTurnLockEscalation` is true.
 * - Sitting idle across turns never resets lock.
 */
export function resolveNextCounterBatteryLockLevel(
  unit: InternalUnit,
  alreadyEmittedThisTurn = false,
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
  if (alreadyEmittedThisTurn && !COUNTER_BATTERY_CONFIG.sameTurnLockEscalation) {
    return unit.counterBatteryLockLevel;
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
  readonly plottedEvent: OriginZonePlottedEvent;
  readonly deploymentClearedEvent: DeploymentZoneClearedEvent | null;
}

/**
 * Updates `unit`'s Counter-Battery Lock level and `lastFiredPosition`, plots a fresh
 * randomly offset Origin Zone on `oppositeSide(unit.side)`, and replaces that Unit's prior one.
 * Against an observer on Acoustic Fallback the Lock never rises above L1.
 */
function plotOriginZone(
  state: InternalMatchState,
  unit: InternalUnit,
  eventTimeSec: number,
): OriginZonePlottedEvent {
  const observerSide = oppositeSide(unit.side);
  const observerHasRadar = hasLivingRadar(state, observerSide);
  const existingZones = state.originZones[observerSide];
  const prevIdx = existingZones.findIndex((z) => z.sourceUnitId === unit.id);
  const alreadyEmittedThisTurn =
    prevIdx !== -1 && existingZones[prevIdx]!.createdOnTurn === state.turnNumber;
  const nextLock = observerHasRadar
    ? resolveNextCounterBatteryLockLevel(unit, alreadyEmittedThisTurn)
    : 1;
  unit.counterBatteryLockLevel = nextLock;
  unit.lastFiredPosition = { x: unit.x, z: unit.z };

  const overclock = activeOverclockMultiplier(state, observerSide);
  const radiusMeters = computeOriginZoneRadiusMeters({
    unitClass: unit.unitClass,
    lockLevel: nextLock,
    observerHasRadar,
    // High gain sharpens the fix on a shot. On another radar's emission it only sees past ridges.
    overclockMultiplier: hasRadar(unit.unitClass) ? null : overclock,
    ridgeMultiplier:
      overclock === null ? computeRidgeMultiplier(state.heights, unit.x, unit.z, unit.side) : 1,
    chaffMultiplier: chaffMultiplierAt(state.chaffClouds, unit),
  });
  const center = sampleOriginZoneCenter({ x: unit.x, z: unit.z }, radiusMeters, state.prng);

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
  const projected = projectOriginZone(internal);
  recordIssuedOriginZone(state, observerSide, projected);

  return {
    type: 'origin_zone_plotted',
    timeSec: eventTimeSec,
    intel: projected,
    replacedOriginZoneId,
  };
}

/**
 * Plots the EM Origin Zone that a High-Gain Overclock gives away. The caller emits the event to the
 * opposing side only (ADR-0002). It leaves the Turn 1 Deployment Zone up: only a shot clears that.
 */
export function recordOverclockOriginZone(
  state: InternalMatchState,
  truck: InternalUnit,
): OriginZonePlottedEvent {
  return plotOriginZone(state, truck, 0);
}

/**
 * Plots the Origin Zone of a Fire Action and clears the opposing Turn 1 Deployment Zone on first
 * contact.
 *
 * Callers emit `plottedEvent` and `deploymentClearedEvent` strictly to `observerSide`
 * so the active shooter never sees the opponent's randomly offset Origin Zone (ADR-0002).
 */
export function recordFireOriginZone(
  state: InternalMatchState,
  unit: InternalUnit,
  eventTimeSec: number,
): RecordedOriginZoneOutcome {
  const observerSide = oppositeSide(unit.side);
  const plottedEvent = plotOriginZone(state, unit, eventTimeSec);

  let deploymentClearedEvent: DeploymentZoneClearedEvent | null = null;
  const existingDeploy = state.deploymentZones[observerSide];
  if (existingDeploy !== null) {
    state.deploymentZones[observerSide] = null;
    deploymentClearedEvent = {
      type: 'deployment_zone_cleared',
      timeSec: eventTimeSec,
      deploymentZoneId: existingDeploy.id,
    };
  }

  return {
    observerSide,
    plottedEvent,
    deploymentClearedEvent,
  };
}

export interface ClearedOriginZoneResult {
  readonly observerSide: FactionSide;
  readonly clearedOriginZoneId: IntelId;
}

/**
 * Clears any active Origin Zone plotted for `destroyedUnit` on the opposing side immediately
 * upon destruction. Callers attach `clearedOriginZoneId` only to timelines viewed by `observerSide`.
 */
export function clearOriginZoneForDestroyedUnit(
  state: InternalMatchState,
  destroyedUnit: InternalUnit,
): ClearedOriginZoneResult | null {
  const observerSide = oppositeSide(destroyedUnit.side);
  const zones = state.originZones[observerSide];
  const idx = zones.findIndex((z) => z.sourceUnitId === destroyedUnit.id);
  if (idx === -1) return null;

  const removed = zones.splice(idx, 1)[0]!;
  return { observerSide, clearedOriginZoneId: removed.id };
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
