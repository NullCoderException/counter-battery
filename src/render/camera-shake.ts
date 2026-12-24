import type * as THREE from 'three';
import type { OrdnanceType } from '../contracts/sim';

/**
 * Camera micro-shake on impact (issue #78).
 *
 * Leak rule (ADR-0001): the amplitude depends only on the ordnance type and how far the
 * impact is from the camera. It deliberately has no hit/miss, damage or target input, so
 * the shake on the player's own shot can never say more than the Impact Contact does.
 *
 * The shake is a small rotation applied to the camera for the draw only (`apply` before
 * rendering, `restore` after), so camera-rig state, picking rays and the compass readout
 * never see it.
 */

/** Peak angular amplitude in radians for an impact right next to the camera. */
const BASE_AMPLITUDE_RAD: Readonly<Record<OrdnanceType, number>> = {
  howitzer_shell_155mm: 0.0075,
  mlrs_rocket: 0.0038,
  // A canister popping shakes nothing.
  howitzer_chaff_155mm: 0,
};

/** Distance at which the amplitude has fallen to half. */
const HALF_DISTANCE_METERS = 180;
/** Beyond this the shake is not perceptible and is skipped. */
const MAX_DISTANCE_METERS = 900;
/** Upper bound however many impacts overlap (a Salvo must not compound into a lurch). */
export const MAX_SHAKE_AMPLITUDE_RAD = 0.009;

export const SHAKE_DURATION_SEC = 0.38;
const SHAKE_FREQUENCY_HZ = 21;

/**
 * Peak shake amplitude in radians for one impact. Inputs are exactly the ordnance type and
 * the distance from the camera to the impact point: do not add a hit/miss or damage input.
 */
export function computeImpactShakeAmplitude(
  ordnanceType: OrdnanceType,
  distanceFromCameraMeters: number,
): number {
  const distance = Number.isFinite(distanceFromCameraMeters)
    ? Math.max(0, distanceFromCameraMeters)
    : MAX_DISTANCE_METERS;
  if (distance >= MAX_DISTANCE_METERS) return 0;
  const falloff = 1 / (1 + distance / HALF_DISTANCE_METERS);
  return Math.min(MAX_SHAKE_AMPLITUDE_RAD, BASE_AMPLITUDE_RAD[ordnanceType] * falloff);
}

export interface CameraShakeOffset {
  readonly pitchRad: number;
  readonly yawRad: number;
}

export interface CameraShakeHandle {
  /** Reduced motion turns the shake off; disabling also stops one in progress. */
  setEnabled(enabled: boolean): void;
  isEnabled(): boolean;
  addImpact(ordnanceType: OrdnanceType, distanceFromCameraMeters: number): void;
  tick(dtSec: number): void;
  /** Current rotation offset; zero when idle or disabled. */
  sample(): CameraShakeOffset;
  isActive(): boolean;
  cancel(): void;
  /** Rotates the camera by the current offset for one draw. Pair with `restore`. */
  apply(camera: THREE.Camera): void;
  restore(camera: THREE.Camera): void;
}

const ZERO_OFFSET: CameraShakeOffset = { pitchRad: 0, yawRad: 0 };

export function createCameraShake(): CameraShakeHandle {
  let enabled = true;
  let amplitude = 0;
  let ageSec = 0;
  let applied = false;
  let savedX = 0;
  let savedY = 0;
  let savedZ = 0;
  let savedW = 1;

  const sample = (): CameraShakeOffset => {
    if (!enabled || amplitude <= 0) return ZERO_OFFSET;
    const k = 1 - ageSec / SHAKE_DURATION_SEC;
    if (k <= 0) return ZERO_OFFSET;
    const envelope = amplitude * k * k;
    const phase = ageSec * SHAKE_FREQUENCY_HZ * Math.PI * 2;
    return {
      pitchRad: envelope * Math.sin(phase),
      // A second, incommensurate frequency keeps the motion from reading as a clean nod.
      yawRad: envelope * 0.6 * Math.sin(phase * 1.37 + 1.1),
    };
  };

  return {
    setEnabled(next: boolean): void {
      enabled = next;
      if (!next) amplitude = 0;
    },

    isEnabled(): boolean {
      return enabled;
    },

    addImpact(ordnanceType: OrdnanceType, distanceFromCameraMeters: number): void {
      if (!enabled) return;
      const next = computeImpactShakeAmplitude(ordnanceType, distanceFromCameraMeters);
      if (next <= 0) return;
      // Overlapping impacts take the stronger of the two rather than adding up.
      const k = Math.max(0, 1 - ageSec / SHAKE_DURATION_SEC);
      const remaining = amplitude * k * k;
      if (next >= remaining) {
        amplitude = next;
        ageSec = 0;
      }
    },

    tick(dtSec: number): void {
      if (amplitude <= 0) return;
      ageSec += Math.max(0, dtSec);
      if (ageSec >= SHAKE_DURATION_SEC) {
        amplitude = 0;
        ageSec = 0;
      }
    },

    sample,

    isActive(): boolean {
      return enabled && amplitude > 0;
    },

    cancel(): void {
      amplitude = 0;
      ageSec = 0;
    },

    apply(camera: THREE.Camera): void {
      if (applied) return;
      const offset = sample();
      if (offset.pitchRad === 0 && offset.yawRad === 0) return;
      const q = camera.quaternion;
      savedX = q.x;
      savedY = q.y;
      savedZ = q.z;
      savedW = q.w;
      applied = true;
      camera.rotateX(offset.pitchRad);
      camera.rotateY(offset.yawRad);
    },

    restore(camera: THREE.Camera): void {
      if (!applied) return;
      applied = false;
      camera.quaternion.set(savedX, savedY, savedZ, savedW);
      camera.updateMatrixWorld();
    },
  };
}
