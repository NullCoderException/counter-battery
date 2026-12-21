import {
  BALLISTICS_CONFIG,
  type ProjectileImpactedEvent,
  type ResolutionTimeline,
  type Vec3,
  type VisibleProjectileLaunchedEvent,
} from '../contracts/sim';

import { buildIncomingPullbackPose } from './impact-contact-overlay';

export const SHOT_CAMERA_LAUNCH_BEAT_SEC = 0.5;
export const SHOT_CAMERA_IMPACT_HOLD_SEC = 1.5;
export const SHOT_CAMERA_INCOMING_HOLD_SEC = 1.0;

export type ShotCameraStage =
  | 'idle'
  | 'launch_beat'
  | 'mid_flight_sweep'
  | 'impact_hold'
  | 'incoming_pullback';

export interface CameraSphericalPose {
  readonly target: Vec3;
  readonly radius: number;
  readonly theta: number;
  readonly phi: number;
}

export interface ShotCameraSample {
  readonly stage: ShotCameraStage;
  readonly pose: CameraSphericalPose;
  readonly dampingRate: number;
}

export interface ShotCameraController {
  startPlayerShot(
    timeline: ResolutionTimeline,
    preFirePose: CameraSphericalPose,
    fovDeg?: number,
    aspect?: number,
  ): boolean;
  startIncomingFire(
    timeline: ResolutionTimeline,
    preFirePose: CameraSphericalPose,
  ): boolean;
  sample(elapsedSec: number): ShotCameraSample | null;
  overrideToManual(): void;
  finishAndGetReturnPose(): CameraSphericalPose | null;
  getImpactHoldSec(): number;
  isActive(): boolean;
  isOverridden(): boolean;
  reset(): void;
}

interface ActiveShotPlan {
  readonly launches: readonly VisibleProjectileLaunchedEvent[];
  readonly preFirePose: CameraSphericalPose;
  readonly launchOrigin: Vec3;
  readonly impactCenter: Vec3;
  readonly impactSpreadRadius: number;
  readonly launchBeatSec: number;
  readonly lastImpactSec: number;
  readonly launchTheta: number;
  readonly sweepTheta: number;
  readonly impactTheta: number;
  readonly fovDeg: number;
  readonly aspect: number;
}

const DEG_TO_RAD = Math.PI / 180;
const MIN_SWEEP_RADIUS = 95;
const MAX_SWEEP_RADIUS = 340;
const LAUNCH_RADIUS = 74;
const LAUNCH_PHI = 1.04;
const SWEEP_PHI = 0.84;
const IMPACT_PHI = 0.86;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function smoothstep01(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function wrapAngleDelta(delta: number): number {
  let d = (delta + Math.PI) % (Math.PI * 2);
  if (d < 0) d += Math.PI * 2;
  return d - Math.PI;
}

function lerpAngle(a: number, b: number, t: number): number {
  return a + wrapAngleDelta(b - a) * t;
}

function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

function evalProjectileAt(launch: VisibleProjectileLaunchedEvent, absTimeSec: number): Vec3 {
  const tau = clamp(absTimeSec - launch.launchTimeSec, 0, Math.max(0, launch.impactTimeSec - launch.launchTimeSec));
  const halfTauSq = 0.5 * tau * tau;
  return {
    x: launch.origin.x + launch.initialVelocity.x * tau + launch.windAccel.x * halfTauSq,
    y:
      launch.origin.y +
      launch.initialVelocity.y * tau -
      BALLISTICS_CONFIG.gravityMetersPerSecSq * halfTauSq,
    z: launch.origin.z + launch.initialVelocity.z * tau + launch.windAccel.z * halfTauSq,
  };
}

function computeRequiredFramingRadius(
  points: readonly Vec3[],
  center: Vec3,
  fovDeg: number,
  aspect: number,
): number {
  let maxDist = 0;
  for (const pt of points) {
    const d = Math.hypot(pt.x - center.x, pt.y - center.y, pt.z - center.z);
    if (d > maxDist) maxDist = d;
  }

  const halfVertFov = (clamp(fovDeg, 25, 75) * 0.5) * DEG_TO_RAD;
  const safeAspect = clamp(aspect, 0.75, 3.0);
  const halfHorizFov = Math.atan(Math.tan(halfVertFov) * safeAspect);
  const minHalfFov = Math.min(halfVertFov, halfHorizFov);
  const sinHalfFov = Math.max(0.2, Math.sin(minHalfFov));

  const required = (maxDist * 1.24) / sinHalfFov;
  return clamp(required, MIN_SWEEP_RADIUS, MAX_SWEEP_RADIUS);
}

/**
 * Pure 3-stage cinematic shot camera controller for player Howitzer & MLRS shots:
 * 1. `launch_beat` (~0.5 s): frames firing Unit and launch azimuth from an angled 3/4 view.
 * 2. `mid_flight_sweep`: high 3/4 sweep keeping all airborne projectiles and all 6 MLRS
 *    rocket trails cleanly framed inside the viewport frustum.
 * 3. `impact_hold` (~1.5 s): holds on the impact cluster / Craters with subtle drift.
 * 4. Smooth return to pre-fire pose on completion—unless immediately overridden by manual
 *    orbit drag or `Esc`, in which case the camera stays strictly under player control.
 */
export function createShotCameraController(): ShotCameraController {
  let plan: ActiveShotPlan | null = null;
  let incomingPlan: {
    readonly preFirePose: CameraSphericalPose;
    readonly pullbackPose: CameraSphericalPose;
  } | null = null;
  let overridden = false;

  return {
    startPlayerShot(
      timeline: ResolutionTimeline,
      preFirePose: CameraSphericalPose,
      fovDeg = 45,
      aspect = 16 / 9,
    ): boolean {
      incomingPlan = null;
      const launches = timeline.events.filter(
        (e): e is VisibleProjectileLaunchedEvent =>
          e.type === 'projectile_launched' &&
          e.visibility === 'visible' &&
          e.shooterSide === timeline.viewerSide,
      );
      if (launches.length === 0) {
        plan = null;
        overridden = false;
        return false;
      }

      const impacts = timeline.events.filter(
        (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
      );

      const launchOrigin = launches[0]!.origin;
      let lastImpactSec = timeline.durationSec;
      for (const l of launches) {
        if (l.impactTimeSec > lastImpactSec) lastImpactSec = l.impactTimeSec;
      }

      // Compute impact centroid across all impacts (or final projectile positions)
      const impactPositions: Vec3[] =
        impacts.length > 0
          ? impacts.map((i) => i.position)
          : launches.map((l) => evalProjectileAt(l, l.impactTimeSec));

      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (const p of impactPositions) {
        sx += p.x;
        sy += p.y;
        sz += p.z;
      }
      const impactCenter: Vec3 = {
        x: sx / impactPositions.length,
        y: sy / impactPositions.length,
        z: sz / impactPositions.length,
      };

      let impactSpreadRadius = 0;
      for (const p of impactPositions) {
        const d = Math.hypot(p.x - impactCenter.x, p.z - impactCenter.z);
        if (d > impactSpreadRadius) impactSpreadRadius = d;
      }

      // Horizontal firing vector from launch -> impact
      const dx = impactCenter.x - launchOrigin.x;
      const dz = impactCenter.z - launchOrigin.z;
      const shotAzRad =
        Math.hypot(dx, dz) > 1e-3
          ? Math.atan2(dx, dz)
          : Math.atan2(launches[0]!.initialVelocity.x, launches[0]!.initialVelocity.z);

      // Behind-the-shooter angle in camera spherical theta (camera offset vector = (sin(theta), cos(theta)))
      const behindShooterTheta = shotAzRad + Math.PI;
      // Pick the lateral side (+1 or -1) closest to the player's pre-fire camera azimuth
      const candidatePlus = behindShooterTheta + 0.58;
      const candidateMinus = behindShooterTheta - 0.58;
      const sideSign =
        Math.abs(wrapAngleDelta(preFirePose.theta - candidatePlus)) <=
        Math.abs(wrapAngleDelta(preFirePose.theta - candidateMinus))
          ? 1
          : -1;

      const launchTheta = behindShooterTheta + sideSign * 0.52;
      const sweepTheta = behindShooterTheta + sideSign * 1.08;
      const impactTheta = behindShooterTheta + sideSign * 0.72;

      const launchBeatSec = Math.min(SHOT_CAMERA_LAUNCH_BEAT_SEC, Math.max(0.18, lastImpactSec * 0.35));

      plan = {
        launches,
        preFirePose: {
          target: { ...preFirePose.target },
          radius: preFirePose.radius,
          theta: preFirePose.theta,
          phi: preFirePose.phi,
        },
        launchOrigin,
        impactCenter,
        impactSpreadRadius,
        launchBeatSec,
        lastImpactSec,
        launchTheta,
        sweepTheta,
        impactTheta,
        fovDeg,
        aspect,
      };
      overridden = false;
      return true;
    },

    startIncomingFire(
      timeline: ResolutionTimeline,
      preFirePose: CameraSphericalPose,
    ): boolean {
      plan = null;
      const pullbackPose = buildIncomingPullbackPose(timeline, preFirePose);
      if (!pullbackPose) {
        incomingPlan = null;
        overridden = false;
        return false;
      }
      incomingPlan = {
        preFirePose: {
          target: { ...preFirePose.target },
          radius: preFirePose.radius,
          theta: preFirePose.theta,
          phi: preFirePose.phi,
        },
        pullbackPose,
      };
      overridden = false;
      return true;
    },

    sample(elapsedSec: number): ShotCameraSample | null {
      if (overridden) return null;
      if (incomingPlan) {
        return {
          stage: 'incoming_pullback',
          pose: incomingPlan.pullbackPose,
          dampingRate: 4.5,
        };
      }
      if (!plan) return null;

      const t = Math.max(0, elapsedSec);

      // Stage 1: ~0.5 s launch beat framing the firing Unit and initial volley ignition
      if (t < plan.launchBeatSec) {
        const frac = smoothstep01(t / Math.max(1e-4, plan.launchBeatSec));
        const dx = plan.impactCenter.x - plan.launchOrigin.x;
        const dz = plan.impactCenter.z - plan.launchOrigin.z;
        const horizLen = Math.max(1, Math.hypot(dx, dz));
        const leadMeters = Math.min(10, horizLen * 0.12);
        const target: Vec3 = {
          x: plan.launchOrigin.x + (dx / horizLen) * leadMeters,
          y: plan.launchOrigin.y + 3.0 + frac * 1.5,
          z: plan.launchOrigin.z + (dz / horizLen) * leadMeters,
        };
        return {
          stage: 'launch_beat',
          pose: {
            target,
            radius: LAUNCH_RADIUS + frac * 10,
            theta: plan.launchTheta,
            phi: LAUNCH_PHI - frac * 0.04,
          },
          dampingRate: 9.0,
        };
      }

      // Stage 2: High 3/4 mid-flight sweep framing ALL airborne projectiles and all 6 rocket trails
      if (t < plan.lastImpactSec) {
        const flightSpan = Math.max(1e-4, plan.lastImpactSec - plan.launchBeatSec);
        const sweepT = smoothstep01((t - plan.launchBeatSec) / flightSpan);

        const trailSamples: Vec3[] = [];
        let sumX = 0;
        let sumY = 0;
        let sumZ = 0;
        for (const launch of plan.launches) {
          if (t < launch.launchTimeSec) continue;
          const endT = Math.min(t, launch.impactTimeSec);
          const steps = 4;
          for (let s = 0; s <= steps; s += 1) {
            const sampleT = launch.launchTimeSec + ((endT - launch.launchTimeSec) * s) / steps;
            const pt = evalProjectileAt(launch, sampleT);
            trailSamples.push(pt);
            sumX += pt.x;
            sumY += pt.y;
            sumZ += pt.z;
          }
        }

        const trailCenter: Vec3 =
          trailSamples.length > 0
            ? {
                x: sumX / trailSamples.length,
                y: sumY / trailSamples.length,
                z: sumZ / trailSamples.length,
              }
            : lerpVec3(plan.launchOrigin, plan.impactCenter, sweepT);

        // Blend smoothly between live trail centroid and impact-bound arc midpoint
        const arcFollowTarget = lerpVec3(trailCenter, plan.impactCenter, sweepT * 0.35);
        const radius = computeRequiredFramingRadius(
          trailSamples,
          arcFollowTarget,
          plan.fovDeg,
          plan.aspect,
        );

        return {
          stage: 'mid_flight_sweep',
          pose: {
            target: arcFollowTarget,
            radius,
            theta: lerpAngle(plan.launchTheta, plan.sweepTheta, sweepT),
            phi: SWEEP_PHI,
          },
          dampingRate: 5.5,
        };
      }

      // Stage 3: ~1.5 s impact hold framing blasts, newly carved Craters, and wrecks
      const holdT = clamp((t - plan.lastImpactSec) / SHOT_CAMERA_IMPACT_HOLD_SEC, 0, 1);
      const impactRadius = clamp(88 + plan.impactSpreadRadius * 3.1, 88, 175);
      return {
        stage: 'impact_hold',
        pose: {
          target: {
            x: plan.impactCenter.x,
            y: plan.impactCenter.y + 2.0,
            z: plan.impactCenter.z,
          },
          radius: impactRadius,
          theta: plan.impactTheta + holdT * 0.12,
          phi: IMPACT_PHI,
        },
        dampingRate: 5.0,
      };
    },

    overrideToManual(): void {
      overridden = true;
      plan = null;
      incomingPlan = null;
    },

    finishAndGetReturnPose(): CameraSphericalPose | null {
      const returnPose = !overridden
        ? (plan?.preFirePose ?? incomingPlan?.preFirePose ?? null)
        : null;
      plan = null;
      incomingPlan = null;
      overridden = false;
      return returnPose;
    },

    getImpactHoldSec(): number {
      if (overridden) return 0;
      if (plan) return SHOT_CAMERA_IMPACT_HOLD_SEC;
      if (incomingPlan) return SHOT_CAMERA_INCOMING_HOLD_SEC;
      return 0;
    },

    isActive(): boolean {
      return (plan !== null || incomingPlan !== null) && !overridden;
    },

    isOverridden(): boolean {
      return overridden;
    },

    reset(): void {
      plan = null;
      incomingPlan = null;
      overridden = false;
    },
  };
}
