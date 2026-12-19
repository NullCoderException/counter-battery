import * as THREE from 'three';
import type { EffectsQuality, PlaybackCue } from '../contracts/client';
import type { UnitClass } from '../contracts/sim';
import type { ParticlePoolHandle } from './particle-pool';

/**
 * Launch effects (issue #83): Howitzer muzzle flash, smoke ring and barrel recoil, and one MLRS
 * backblast dust pulse per rocket in the ripple.
 *
 * LEAK RULE (ADR-0001): the only trigger is the `projectile_launched` playback cue, which exists
 * only for the viewer's own projectiles, and the effect is anchored to a friendly Unit mesh.
 * A hidden enemy launch has no cue and no mesh, so it can never produce an emission here.
 *
 * Everything is drawn from the shared particle pool (#77), so firing allocates no GPU resources.
 */

/** The part of a friendly Unit mesh the launch effects need. */
export interface LaunchEffectUnit {
  readonly unitClass: UnitClass;
  readonly group: THREE.Object3D;
  getMuzzlePose(outPosition: THREE.Vector3, outDirection: THREE.Vector3): void;
  triggerRecoil(): void;
}

export interface LaunchEffectsDeps {
  readonly pool: Pick<ParticlePoolHandle, 'emit'>;
  /** Friendly Unit meshes only. */
  getUnit(unitId: string): LaunchEffectUnit | undefined;
  getQuality(): EffectsQuality;
  /** Injectable for tests. */
  readonly random?: () => number;
}

export interface LaunchEffectsHandle {
  handleCue(cue: PlaybackCue): void;
}

interface HowitzerCounts {
  readonly flash: number;
  readonly ring: number;
  readonly puff: number;
}

const HOWITZER_COUNTS: Readonly<Record<EffectsQuality, HowitzerCounts>> = {
  high: { flash: 10, ring: 16, puff: 6 },
  low: { flash: 5, ring: 8, puff: 3 },
};

const BACKBLAST_COUNT: Readonly<Record<EffectsQuality, number>> = { high: 12, low: 5 };

/** Distance from the MLRS pod mouth back to the ground point under the pod's rear, in metres. */
const MLRS_BACKBLAST_SETBACK_METERS = 4.4;

type Rgb = readonly [number, number, number];
const FLASH_CORE_START: Rgb = [1, 0.97, 0.82];
const FLASH_CORE_END: Rgb = [1, 0.7, 0.25];
const FLASH_START: Rgb = [1, 0.9, 0.55];
const FLASH_END: Rgb = [1, 0.45, 0.1];
const SMOKE_START: Rgb = [0.8, 0.78, 0.74];
const SMOKE_END: Rgb = [0.52, 0.52, 0.52];
const DUST_START: Rgb = [0.66, 0.58, 0.46];
const DUST_END: Rgb = [0.42, 0.4, 0.36];

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const WORLD_X = new THREE.Vector3(1, 0, 0);

export function createLaunchEffects(deps: LaunchEffectsDeps): LaunchEffectsHandle {
  const { pool } = deps;
  const random = deps.random ?? Math.random;

  // Scratch vectors, reused for every launch.
  const muzzle = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const sideU = new THREE.Vector3();
  const sideV = new THREE.Vector3();
  const back = new THREE.Vector3();
  const lateral = new THREE.Vector3();

  const emitHowitzerLaunch = (quality: EffectsQuality): void => {
    const counts = HOWITZER_COUNTS[quality];

    // Basis perpendicular to the barrel, for the smoke ring and flash spread.
    sideU.crossVectors(dir, Math.abs(dir.y) > 0.95 ? WORLD_X : WORLD_UP).normalize();
    sideV.crossVectors(dir, sideU).normalize();

    // Muzzle flash: one bright core plus a short forward-biased burst.
    pool.emit({
      position: { x: muzzle.x + dir.x * 0.6, y: muzzle.y + dir.y * 0.6, z: muzzle.z + dir.z * 0.6 },
      velocity: { x: dir.x * 5, y: dir.y * 5, z: dir.z * 5 },
      lifetimeSec: 0.11,
      sizeStart: 3.4,
      sizeEnd: 5.2,
      colorStart: FLASH_CORE_START,
      colorEnd: FLASH_CORE_END,
      alphaStart: 0.95,
      alphaEnd: 0,
    });
    for (let i = 0; i < counts.flash; i += 1) {
      const angle = random() * Math.PI * 2;
      const spread = random() * 7;
      const forward = 16 + random() * 26;
      const cu = Math.cos(angle) * spread;
      const cv = Math.sin(angle) * spread;
      pool.emit({
        position: { x: muzzle.x, y: muzzle.y, z: muzzle.z },
        velocity: {
          x: dir.x * forward + sideU.x * cu + sideV.x * cv,
          y: dir.y * forward + sideU.y * cu + sideV.y * cv,
          z: dir.z * forward + sideU.z * cu + sideV.z * cv,
        },
        lifetimeSec: 0.08 + random() * 0.1,
        sizeStart: 1.9,
        sizeEnd: 0.5,
        colorStart: FLASH_START,
        colorEnd: FLASH_END,
        alphaStart: 0.95,
        alphaEnd: 0,
        drag: 5,
      });
    }

    // Smoke ring: evenly spaced around the barrel axis, expanding outward and drifting forward.
    for (let i = 0; i < counts.ring; i += 1) {
      const angle = (i / counts.ring) * Math.PI * 2;
      const cu = Math.cos(angle);
      const cv = Math.sin(angle);
      const outward = 5.5 + random() * 1.5;
      pool.emit({
        position: {
          x: muzzle.x + (sideU.x * cu + sideV.x * cv) * 0.35,
          y: muzzle.y + (sideU.y * cu + sideV.y * cv) * 0.35,
          z: muzzle.z + (sideU.z * cu + sideV.z * cv) * 0.35,
        },
        velocity: {
          x: (sideU.x * cu + sideV.x * cv) * outward + dir.x * 3.5,
          y: (sideU.y * cu + sideV.y * cv) * outward + dir.y * 3.5,
          z: (sideU.z * cu + sideV.z * cv) * outward + dir.z * 3.5,
        },
        lifetimeSec: 0.8 + random() * 0.45,
        sizeStart: 0.9,
        sizeEnd: 2.8,
        colorStart: SMOKE_START,
        colorEnd: SMOKE_END,
        alphaStart: 0.55,
        alphaEnd: 0,
        gravityScale: -0.03,
        windDrift: 1.6,
        drag: 2.6,
      });
    }

    // A small puff of propellant smoke carried forward out of the muzzle.
    for (let i = 0; i < counts.puff; i += 1) {
      const forward = 5 + random() * 9;
      pool.emit({
        position: { x: muzzle.x, y: muzzle.y, z: muzzle.z },
        velocity: {
          x: dir.x * forward + (random() - 0.5) * 2,
          y: dir.y * forward + (random() - 0.5) * 2,
          z: dir.z * forward + (random() - 0.5) * 2,
        },
        lifetimeSec: 0.7 + random() * 0.6,
        sizeStart: 1.1,
        sizeEnd: 3.4 + random() * 1.2,
        colorStart: SMOKE_START,
        colorEnd: SMOKE_END,
        alphaStart: 0.45,
        alphaEnd: 0,
        gravityScale: -0.04,
        windDrift: 1.8,
        drag: 2.2,
      });
    }
  };

  const emitMlrsBackblast = (groundY: number, quality: EffectsQuality): void => {
    // Horizontal direction opposite to the line of fire; the blast washes over the ground there.
    back.set(-dir.x, 0, -dir.z);
    if (back.lengthSq() < 1e-6) back.set(0, 0, 1);
    back.normalize();
    lateral.set(-back.z, 0, back.x);

    const baseX = muzzle.x - dir.x * MLRS_BACKBLAST_SETBACK_METERS;
    const baseZ = muzzle.z - dir.z * MLRS_BACKBLAST_SETBACK_METERS;
    const count = BACKBLAST_COUNT[quality];
    for (let i = 0; i < count; i += 1) {
      const rearward = 5 + random() * 10;
      const sideways = (random() - 0.5) * 9;
      const jitter = (random() - 0.5) * 1.6;
      pool.emit({
        position: {
          x: baseX + lateral.x * jitter,
          y: groundY + 0.35,
          z: baseZ + lateral.z * jitter,
        },
        velocity: {
          x: back.x * rearward + lateral.x * sideways,
          y: 1.2 + random() * 3.8,
          z: back.z * rearward + lateral.z * sideways,
        },
        lifetimeSec: 0.8 + random() * 0.8,
        sizeStart: 1.1,
        sizeEnd: 4 + random() * 2.2,
        colorStart: DUST_START,
        colorEnd: DUST_END,
        alphaStart: 0.5,
        alphaEnd: 0,
        gravityScale: 0.2,
        windDrift: 2,
        drag: 1.9,
      });
    }
  };

  return {
    handleCue(cue: PlaybackCue): void {
      if (cue.type !== 'projectile_launched') return;
      const unit = deps.getUnit(cue.unitId);
      if (!unit) return;
      unit.getMuzzlePose(muzzle, dir);
      const quality = deps.getQuality();
      if (unit.unitClass === 'howitzer') {
        emitHowitzerLaunch(quality);
        unit.triggerRecoil();
      } else {
        emitMlrsBackblast(unit.group.position.y, quality);
      }
    },
  };
}
