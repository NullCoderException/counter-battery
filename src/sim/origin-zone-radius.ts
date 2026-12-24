import {
  COUNTER_BATTERY_CONFIG,
  type CounterBatteryLockLevel,
  type UnitClass,
} from '../contracts/sim';

export interface OriginZoneRadiusInput {
  /** Class of the Unit that fired, or `'radar'` for an EM Origin Zone. */
  readonly unitClass: UnitClass;
  readonly lockLevel: CounterBatteryLockLevel;
  /** Whether the side that gets the zone has a living Radar Truck. */
  readonly observerHasRadar: boolean;
  /** `overclockMultiplierAt` while that truck runs in High-Gain Mode, else `null`. */
  readonly overclockMultiplier: number | null;
  /** Radar Masking of the firing point (`computeRidgeMultiplier`). An Overclock sees past it. */
  readonly ridgeMultiplier?: number;
  /** Chaff over the firing point (`chaffMultiplierAt`). An Overclock does not see past it. */
  readonly chaffMultiplier?: number;
}

/**
 * The one Origin Zone radius formula (issue #112, ADR-0007):
 *
 * `max(floor, base × lock × overclock × min(cap, fallback × ridge × chaff))`
 *
 * - Without a living Radar Truck the observer is on Acoustic Fallback: no Lock tightening, no
 *   Overclock, and wider zones.
 * - Under Overclock the Lock and Chaff still count, and ridge masking does not.
 */
export function computeOriginZoneRadiusMeters(input: OriginZoneRadiusInput): number {
  const cfg = COUNTER_BATTERY_CONFIG;
  const { unitClass, observerHasRadar, ridgeMultiplier = 1, chaffMultiplier = 1 } = input;
  const overclock = observerHasRadar ? input.overclockMultiplier : null;
  const lock = observerHasRadar ? cfg.lockLevelRadiusMultiplier[input.lockLevel] : 1;
  const fallback = observerHasRadar ? 1 : cfg.acousticFallbackMultiplier;
  const ridge = overclock === null ? ridgeMultiplier : 1;
  const widening = Math.min(cfg.maxOriginZoneWideningMultiplier, fallback * ridge * chaffMultiplier);
  return Math.max(
    cfg.originZoneMinRadiusMeters,
    cfg.originZoneBaseRadiusMeters[unitClass] * lock * (overclock ?? 1) * widening,
  );
}

/**
 * Radius multiplier of a High-Gain Overclock for a Radar Truck this far above the playable mean
 * elevation (`COUNTER_BATTERY_CONFIG.overclockHighGroundMeters`). Lower ground gives no malus.
 */
export function overclockMultiplierAt(metersAbovePlayableMean: number): number {
  const cfg = COUNTER_BATTERY_CONFIG;
  const t = Math.max(0, Math.min(1, metersAbovePlayableMean / cfg.overclockHighGroundMeters));
  const smooth = t * t * (3 - 2 * t);
  return (
    cfg.overclockMultiplier +
    (cfg.overclockHighGroundMultiplier - cfg.overclockMultiplier) * smooth
  );
}
