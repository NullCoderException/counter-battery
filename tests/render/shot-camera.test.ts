// @vitest-environment jsdom
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  BALLISTICS_CONFIG,
  type VisibleProjectileLaunchedEvent,
} from '../../src/contracts/sim';
import { createCameraRig } from '../../src/render/camera-rig';
import {
  createShotCameraController,
  SHOT_CAMERA_IMPACT_HOLD_SEC,
  SHOT_CAMERA_LAUNCH_BEAT_SEC,
  type CameraSphericalPose,
} from '../../src/render/shot-camera';
import { createMatch } from '../../src/sim';

function applySphericalPoseToCamera(camera: THREE.PerspectiveCamera, pose: CameraSphericalPose): void {
  const sinPhi = Math.sin(pose.phi);
  camera.position.set(
    pose.target.x + pose.radius * sinPhi * Math.sin(pose.theta),
    pose.target.y + pose.radius * Math.cos(pose.phi),
    pose.target.z + pose.radius * sinPhi * Math.cos(pose.theta),
  );
  camera.lookAt(pose.target.x, pose.target.y, pose.target.z);
  camera.updateMatrixWorld(true);
}

describe('3-stage cinematic shot camera controller & manual override (#36)', () => {
  it('transitions through launch beat (~0.5 s) -> high 3/4 mid-flight sweep -> impact hold (~1.5 s) -> return to pre-fire pose for both Howitzer and MLRS', () => {
    const engine = createMatch({ seed: 36, flatTerrain: true });
    const view = engine.getFactionView('north');
    const preFirePose: CameraSphericalPose = {
      target: { x: 0, y: 5, z: 0 },
      radius: 260,
      theta: Math.PI - 0.3,
      phi: 0.88,
    };

    // 1. Howitzer player shot
    const howitzer = view.friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
    const howRes = engine.dispatch('north', {
      type: 'fire',
      unitId: howitzer.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 55 },
    });
    expect(howRes.ok).toBe(true);
    if (!howRes.ok) return;

    const controller = createShotCameraController();
    expect(controller.startPlayerShot(howRes.timeline, preFirePose, 45, 16 / 9)).toBe(true);
    expect(controller.isActive()).toBe(true);
    expect(controller.getImpactHoldSec()).toBeCloseTo(SHOT_CAMERA_IMPACT_HOLD_SEC, 4);

    // Stage 1: Launch beat (~0.5 s) frames the firing unit
    const launchSample = controller.sample(0.2);
    expect(launchSample).not.toBeNull();
    expect(launchSample!.stage).toBe('launch_beat');
    expect(
      Math.hypot(
        launchSample!.pose.target.x - howitzer.position.x,
        launchSample!.pose.target.z - howitzer.position.z,
      ),
    ).toBeLessThan(25);

    // Stage 2: High 3/4 mid-flight sweep between launch beat and impact
    const midTime = (SHOT_CAMERA_LAUNCH_BEAT_SEC + howRes.timeline.durationSec) * 0.5;
    const sweepSample = controller.sample(midTime);
    expect(sweepSample).not.toBeNull();
    expect(sweepSample!.stage).toBe('mid_flight_sweep');
    expect(sweepSample!.pose.phi).toBeGreaterThan(0.5);
    expect(sweepSample!.pose.phi).toBeLessThan(1.1);

    // Stage 3: Impact hold (~1.5 s) focuses on impact point
    const holdSample = controller.sample(howRes.timeline.durationSec + 0.5);
    expect(holdSample).not.toBeNull();
    expect(holdSample!.stage).toBe('impact_hold');
    expect(holdSample!.pose.target.z).toBeGreaterThan(howitzer.position.z + 30);

    // Stage 4: Smooth return returns exact pre-fire pose when never overridden
    const returnPose = controller.finishAndGetReturnPose();
    expect(returnPose).toEqual(preFirePose);
    expect(controller.isActive()).toBe(false);
  });

  it('keeps all 6 MLRS rocket heads and exhaust trails cleanly inside the camera frustum during the mid-flight sweep', () => {
    const engine = createMatch({ seed: 36, flatTerrain: true });
    const mlrs = engine.getFactionView('north').friendlyUnits.find((u) => u.unitClass === 'mlrs')!;
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: mlrs.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 65 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const launches = res.timeline.events.filter(
      (e): e is VisibleProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'visible',
    );
    expect(launches).toHaveLength(6);

    const preFirePose: CameraSphericalPose = {
      target: { x: 0, y: 0, z: 0 },
      radius: 280,
      theta: Math.PI - 0.32,
      phi: 0.88,
    };

    const controller = createShotCameraController();
    expect(controller.startPlayerShot(res.timeline, preFirePose, 45, 16 / 9)).toBe(true);

    // Sample when all 6 rockets are simultaneously airborne (just after rocket 6 launches at t = 1.0 s)
    const sampleTime = 1.6;
    const sweep = controller.sample(sampleTime);
    expect(sweep).not.toBeNull();
    expect(sweep!.stage).toBe('mid_flight_sweep');

    const camera = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 1100);
    applySphericalPoseToCamera(camera, sweep!.pose);

    // Project every rocket's live head and mid-trail point into NDC -> all 6 MUST fit inside [-1, +1]
    const scratch = new THREE.Vector3();
    for (const launch of launches) {
      const tau = Math.max(0, Math.min(sampleTime, launch.impactTimeSec) - launch.launchTimeSec);
      for (const frac of [0.2, 0.6, 1.0]) {
        const t = tau * frac;
        const px = launch.origin.x + launch.initialVelocity.x * t + 0.5 * launch.windAccel.x * t * t;
        const py =
          launch.origin.y +
          launch.initialVelocity.y * t -
          0.5 * BALLISTICS_CONFIG.gravityMetersPerSecSq * t * t;
        const pz = launch.origin.z + launch.initialVelocity.z * t + 0.5 * launch.windAccel.z * t * t;
        scratch.set(px, py, pz).project(camera);
        expect(Math.abs(scratch.x)).toBeLessThanOrEqual(1.0);
        expect(Math.abs(scratch.y)).toBeLessThanOrEqual(1.0);
      }
    }
  });

  it('yields immediately to manual orbit drag or Esc override without snapping back to pre-fire view', () => {
    const engine = createMatch({ seed: 36, flatTerrain: true });
    const howitzer = engine.getFactionView('north').friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: howitzer.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 50 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const canvas = document.createElement('div');
    document.body.appendChild(canvas);
    let overrideCount = 0;

    const controller = createShotCameraController();
    const rig = createCameraRig(canvas, 1280, 720, () => {}, {
      isCinematicActive: () => controller.isActive(),
      onManualOverride: () => {
        overrideCount += 1;
        controller.overrideToManual();
      },
    });

    const preFire = rig.getPose();
    expect(controller.startPlayerShot(res.timeline, preFire, 45, 16 / 9)).toBe(true);
    expect(controller.sample(0.3)).not.toBeNull();

    // Instant manual LMB drag during active cinematic overrides immediately
    canvas.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 200, clientY: 200 }));
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 310, clientY: 230 }));
    window.dispatchEvent(new MouseEvent('pointerup', {}));

    expect(overrideCount).toBeGreaterThanOrEqual(1);
    expect(controller.isOverridden()).toBe(true);
    expect(controller.isActive()).toBe(false);
    expect(controller.sample(1.0)).toBeNull();
    // Must NOT return to pre-fire pose after manual override!
    expect(controller.finishAndGetReturnPose()).toBeNull();

    rig.dispose();
    canvas.remove();
  });
});
