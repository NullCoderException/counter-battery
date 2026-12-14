import {
  UNIT_PROFILES,
  WIND_CONFIG,
  type UnitClass,
  type Vec2,
  type WindVector,
} from '../contracts/sim';
import type { Prng } from './prng';

const DEG_TO_RAD = Math.PI / 180;

function normalizeHeadingDeg(headingDeg: number): number {
  const wrapped = headingDeg % 360;
  return wrapped < 0 ? wrapped + 360 : wrapped === 0 ? 0 : wrapped;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function buildWindVector(speed: number, headingDeg: number): WindVector {
  const clampedSpeed = clamp(
    speed,
    WIND_CONFIG.minSpeedMetersPerSecSq,
    WIND_CONFIG.maxSpeedMetersPerSecSq,
  );
  const normalizedHeading = normalizeHeadingDeg(headingDeg);
  const rad = normalizedHeading * DEG_TO_RAD;
  return {
    x: Math.sin(rad) * clampedSpeed,
    z: -Math.cos(rad) * clampedSpeed,
    speed: clampedSpeed,
    headingDeg: normalizedHeading,
  };
}

/**
 * Initializes Turn 1 battlefield wind deterministically via `sfc32` in
 * `[turn1MinSpeedMetersPerSecSq, turn1MaxSpeedMetersPerSecSq]` at a random compass heading.
 */
export function createInitialWind(prng: Prng): WindVector {
  const minSpeed = WIND_CONFIG.turn1MinSpeedMetersPerSecSq;
  const maxSpeed = WIND_CONFIG.turn1MaxSpeedMetersPerSecSq;
  const speed = minSpeed + prng.next() * (maxSpeed - minSpeed);
  const headingDeg = prng.next() * 360;
  return buildWindVector(speed, headingDeg);
}

/**
 * Shifts battlefield wind at the start of every turn by at most
 * `±maxTurnSpeedDeltaMetersPerSecSq` and `±maxTurnHeadingDeltaDeg`,
 * clamped to `[minSpeedMetersPerSecSq, maxSpeedMetersPerSecSq]`.
 */
export function shiftWind(current: WindVector, prng: Prng): WindVector {
  const speedDelta = (prng.next() * 2 - 1) * WIND_CONFIG.maxTurnSpeedDeltaMetersPerSecSq;
  const headingDelta = (prng.next() * 2 - 1) * WIND_CONFIG.maxTurnHeadingDeltaDeg;
  return buildWindVector(current.speed + speedDelta, current.headingDeg + headingDelta);
}

export function computeUnitWindAccel(wind: WindVector, unitClass: UnitClass): Vec2 {
  const sensitivity = UNIT_PROFILES[unitClass].windSensitivity;
  return {
    x: wind.x * sensitivity,
    z: wind.z * sensitivity,
  };
}
