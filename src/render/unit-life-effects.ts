import type { EffectsQuality } from '../contracts/client';
import type { Vec3 } from '../contracts/sim';
import type { ParticlePoolHandle } from './particle-pool';

/**
 * Unit life effects (issue #84): scoot dust and damage smoke, drawn through the shared
 * particle pool so they add no meshes, materials or GPU buffers.
 *
 * LEAK RULE (ADR-0001): both effects are for the viewer's own Units only. Scoot dust is fed
 * solely by `TimelineVisualHooks.onFriendlyScootProgress`, which never fires for an opposing
 * move, and damage smoke is fed from `FactionView.friendlyUnits`. Hidden living enemy Units
 * get no dust, smoke or motion. Wrecks keep their own smoke (`wreck-mesh.ts`).
 */

/** Friendly Units below this HP fraction trail thin smoke. */
export const DAMAGE_SMOKE_HP_FRACTION = 0.5;

export function isDamageSmoking(unit: {
  readonly hp: number;
  readonly maxHp: number;
  readonly destroyed: boolean;
}): boolean {
  return !unit.destroyed && unit.maxHp > 0 && unit.hp / unit.maxHp < DAMAGE_SMOKE_HP_FRACTION;
}

export interface UnitLifeEffectsHandle {
  /**
   * Feeds one playback frame of a friendly Scoot. Dust is emitted per metre travelled, so it is
   * frame-rate independent and stops by itself when the Unit stops.
   */
  scootProgress(unitId: string, position: Vec3, headingRad: number): void;
  /** Advances damage smoke for one smoking friendly Unit at its current world position. */
  smokeTick(unitId: string, position: Vec3, dtSec: number): void;
  setQuality(quality: EffectsQuality): void;
  /** Forgets per-Unit trail state (call when a new timeline starts). Emits nothing. */
  reset(): void;
}

const DUST_SPACING_METERS: Readonly<Record<EffectsQuality, number>> = { high: 0.9, low: 2.2 };
const SMOKE_INTERVAL_SEC: Readonly<Record<EffectsQuality, number>> = { high: 0.22, low: 0.5 };
/** A larger single-frame jump is a teleport (new turn, fast-forward), not driving: no dust. */
const MAX_DUST_STEP_METERS = 8;
/** Bounds work after a long frame or a backgrounded tab. */
const MAX_PUFFS_PER_CALL = 6;

const DUST_COLOR_START: readonly [number, number, number] = [0.66, 0.59, 0.47];
const DUST_COLOR_END: readonly [number, number, number] = [0.46, 0.43, 0.38];
const SMOKE_COLOR_START: readonly [number, number, number] = [0.12, 0.12, 0.14];
const SMOKE_COLOR_END: readonly [number, number, number] = [0.36, 0.37, 0.4];

interface TrailState {
  x: number;
  z: number;
  carryMeters: number;
}

export function createUnitLifeEffects(
  pool: ParticlePoolHandle,
  random: () => number = Math.random,
): UnitLifeEffectsHandle {
  const trails = new Map<string, TrailState>();
  const smokeClocks = new Map<string, number>();
  let quality: EffectsQuality = 'high';

  const emitDustPuff = (position: Vec3, headingRad: number): void => {
    // Heading is a compass bearing (0 = -Z, 90° = +X); dust is kicked up behind the chassis.
    const backX = -Math.sin(headingRad);
    const backZ = Math.cos(headingRad);
    const side = (random() - 0.5) * 2.6;
    pool.emit({
      position: {
        x: position.x + backX * 2.2 + backZ * side,
        y: position.y + 0.25,
        z: position.z + backZ * 2.2 - backX * side,
      },
      velocity: {
        x: backX * (0.6 + random() * 0.9) + (random() - 0.5) * 0.8,
        y: 0.7 + random() * 0.9,
        z: backZ * (0.6 + random() * 0.9) + (random() - 0.5) * 0.8,
      },
      lifetimeSec: 0.8 + random() * 0.6,
      sizeStart: 0.9,
      sizeEnd: 2.6 + random() * 1.2,
      colorStart: DUST_COLOR_START,
      colorEnd: DUST_COLOR_END,
      alphaStart: 0.42,
      alphaEnd: 0,
      gravityScale: 0.05,
      windDrift: 1.6,
      drag: 1.4,
    });
  };

  const emitSmokeWisp = (position: Vec3): void => {
    pool.emit({
      position: {
        x: position.x + (random() - 0.5) * 0.9,
        y: position.y + 2.1,
        z: position.z + (random() - 0.5) * 0.9,
      },
      velocity: {
        x: (random() - 0.5) * 0.35,
        y: 1.8 + random() * 0.8,
        z: (random() - 0.5) * 0.35,
      },
      lifetimeSec: 2.2 + random() * 0.9,
      sizeStart: 0.8,
      sizeEnd: 2.3 + random() * 0.7,
      colorStart: SMOKE_COLOR_START,
      colorEnd: SMOKE_COLOR_END,
      alphaStart: 0.7,
      alphaEnd: 0,
      windDrift: 1.2,
      drag: 0.25,
    });
  };

  return {
    scootProgress(unitId: string, position: Vec3, headingRad: number): void {
      const trail = trails.get(unitId);
      if (!trail) {
        trails.set(unitId, { x: position.x, z: position.z, carryMeters: 0 });
        return;
      }
      const step = Math.hypot(position.x - trail.x, position.z - trail.z);
      trail.x = position.x;
      trail.z = position.z;
      if (step > MAX_DUST_STEP_METERS) {
        trail.carryMeters = 0;
        return;
      }
      trail.carryMeters += step;
      const spacing = DUST_SPACING_METERS[quality];
      let puffs = 0;
      while (trail.carryMeters >= spacing && puffs < MAX_PUFFS_PER_CALL) {
        trail.carryMeters -= spacing;
        emitDustPuff(position, headingRad);
        puffs += 1;
      }
      if (trail.carryMeters >= spacing) trail.carryMeters = 0;
    },

    smokeTick(unitId: string, position: Vec3, dtSec: number): void {
      const interval = SMOKE_INTERVAL_SEC[quality];
      let clock = (smokeClocks.get(unitId) ?? interval) + Math.max(0, dtSec);
      if (clock >= interval) {
        // One wisp per call at most: a long frame must not burst.
        clock = Math.min(clock - interval, interval);
        emitSmokeWisp(position);
      }
      smokeClocks.set(unitId, clock);
    },

    setQuality(next: EffectsQuality): void {
      quality = next;
    },

    reset(): void {
      trails.clear();
    },
  };
}
