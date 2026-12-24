import {
  DEFAULT_BATTERY_ROSTER,
  MAX_BATTERY_UNITS,
  UNIT_PROFILES,
  deriveUnitId,
  isArmed,
  type BatteryRoster,
  type FactionSide,
  type MatchConfig,
  type UnitClass,
  type Vec2,
} from '../contracts/sim';
import { startingChaffRounds } from './chaff';
import type { InternalUnit } from './snapshot';

export type SideRosters = Readonly<Record<FactionSide, BatteryRoster>>;

/** One Unit of a roster and where it starts. Lists keep roster order. */
export interface UnitPlacement {
  readonly unitClass: UnitClass;
  readonly position: Vec2;
}

export function isUnitClass(value: unknown): value is UnitClass {
  return typeof value === 'string' && Object.hasOwn(UNIT_PROFILES, value);
}

function resolveRoster(side: FactionSide, roster: BatteryRoster | undefined): BatteryRoster {
  if (roster === undefined) return DEFAULT_BATTERY_ROSTER;
  if (roster.length < 1 || roster.length > MAX_BATTERY_UNITS) {
    throw new RangeError(
      `The ${side} roster has ${roster.length} Units; expected 1 to ${MAX_BATTERY_UNITS}.`,
    );
  }
  for (const unitClass of roster) {
    if (!isUnitClass(unitClass)) {
      throw new RangeError(`The ${side} roster names an unknown Unit class '${String(unitClass)}'.`);
    }
  }
  if (!roster.some(isArmed)) {
    throw new RangeError(`The ${side} roster has no firing Unit, so it would start Battery Silenced.`);
  }
  return [...roster];
}

export function resolveRosters(rosters: MatchConfig['rosters']): SideRosters {
  return {
    north: resolveRoster('north', rosters?.north),
    south: resolveRoster('south', rosters?.south),
  };
}

/** Fresh full-strength Units for one side, in placement order. */
export function createBatteryUnits(
  side: FactionSide,
  placements: readonly UnitPlacement[],
): InternalUnit[] {
  const countByClass = new Map<UnitClass, number>();
  return placements.map(({ unitClass, position }) => {
    const ordinal = (countByClass.get(unitClass) ?? 0) + 1;
    countByClass.set(unitClass, ordinal);
    const profile = UNIT_PROFILES[unitClass];
    return {
      id: deriveUnitId(side, unitClass, ordinal),
      side,
      unitClass,
      x: position.x,
      z: position.z,
      hp: profile.maxHp,
      remainingBudgetMeters: 0,
      needsReload: false,
      isPinned: false,
      fireActionSpent: false,
      remainingChaffRounds: startingChaffRounds(unitClass),
      overclocked: false,
      counterBatteryLockLevel: 1,
      lastFiredPosition: null,
      destroyedOnTurn: null,
    };
  });
}

/**
 * North start points of the flat-terrain Battery; South mirrors them through the map centre. The
 * third one is the Radar Truck's in the default roster: behind the firing Units, like its pad on
 * generated terrain.
 */
const FLAT_TRIO: readonly Vec2[] = [
  { x: -26, z: -80 },
  { x: 26, z: -68 },
  { x: -62, z: -108 },
];

/** Compact start points for a larger Battery; all four fit inside one Deployment Zone. */
export const COMPACT_FORMATION: readonly Vec2[] = [
  { x: -21, z: -70 },
  { x: 28, z: -70 },
  { x: 3.5, z: -108 },
  { x: -46, z: -108 },
];

/** Puts a roster on the North start points in `preferred`, or on `COMPACT_FORMATION` when it needs more. */
export function placeInFormation(
  side: FactionSide,
  roster: BatteryRoster,
  preferred: readonly Vec2[],
): UnitPlacement[] {
  const slots = roster.length <= preferred.length ? preferred : COMPACT_FORMATION;
  return roster.map((unitClass, i) => {
    const slot = slots[i]!;
    return {
      unitClass,
      position: side === 'north' ? slot : { x: -slot.x, z: -slot.z },
    };
  });
}

/**
 * Flat-terrain Batteries, within the spawn fairness limits: friendly Units at least 45 m apart,
 * opposing Units at least 140 m apart and within the 200 m MLRS reach of one another, and every
 * Unit at least 12 m inside the playable bounds.
 */
export function createFlatBatteryUnits(rosters: SideRosters): InternalUnit[] {
  return (['north', 'south'] as const).flatMap((side) =>
    createBatteryUnits(side, placeInFormation(side, rosters[side], FLAT_TRIO)),
  );
}
