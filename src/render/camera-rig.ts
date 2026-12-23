import * as THREE from 'three';
import type { CameraFocusTarget, SectorBookmark } from '../contracts/client';
import type { FactionView } from '../contracts/sim';
import type { CameraSphericalPose } from './shot-camera';

export interface CameraBookmarkPose {
  readonly target: THREE.Vector3;
  radius: number;
  theta: number;
  phi: number;
}

export interface CameraRigOptions {
  readonly isOffDiorama?: (clientX: number, clientY: number) => boolean;
  readonly isCinematicActive?: () => boolean;
  readonly onManualOverride?: () => void;
}

export interface CameraRigHandle {
  readonly camera: THREE.PerspectiveCamera;
  syncFromView(view: FactionView): void;
  focus(target: CameraFocusTarget): void;
  getPose(): CameraSphericalPose;
  setGoalPose(pose: CameraSphericalPose, dampingRate?: number): void;
  tick(dtSec: number): void;
  cancelTransition(): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

const FORWARD_SCRATCH = new THREE.Vector3();
const DAMPING_RATE = 7.5;
const MIN_RADIUS = 62;
const MAX_RADIUS = 360;
const MIN_PHI = 0.26;
const MAX_PHI = 1.38;
/** How far the look-at point may slide from the Battlefield centre (it is 256 m across). */
const PAN_LIMIT = 140;

/**
 * Default Whole-Valley diorama framing: behind the Player's `-Z` (north) half, swung
 * ~17° to the west, looking south-south-east across the ridge toward the AI `+Z` sector.
 *
 * Tuned (#56) by projecting every playable corner and both friendly spawn positions
 * (±10 m Scoot footprint) for seeds 1–120 at 1280×720 and 1440×900: the whole playable
 * area (corners at their real terrain height) stays on screen below the top bar, and no
 * friendly unit lands under the bottom-left battery cards or the bottom-right
 * fire-control dock. The look-at point is pulled toward the player's half so the near
 * edge clears the bottom HUD.
 */
const DEFAULT_VALLEY_THETA = Math.PI + 0.3;
const DEFAULT_VALLEY_PHI = 0.75;
const DEFAULT_VALLEY_RADIUS = 330;
const DEFAULT_VALLEY_TARGET_X = -30;
const DEFAULT_VALLEY_TARGET_Z = -30;

/**
 * How the Whole-Valley view is framed for a viewport. The HUD covers different parts of a phone
 * screen than of a desktop one, so the picture is shifted into the part left free and, on a
 * portrait phone, the Battlefield is seen end-on through a wider lens so it fits the width.
 * The size limits match the phone media queries in `src/ui/hud-mobile.css`.
 */
export interface ViewportFraming {
  readonly kind: 'desktop' | 'phone-portrait' | 'phone-landscape';
  readonly fovDeg: number;
  readonly maxRadius: number;
  readonly valleyTheta: number;
  readonly valleyPhi: number;
  readonly valleyRadius: number;
  readonly valleyTargetX: number;
  readonly valleyTargetZ: number;
  /** Where the middle of the picture sits, as a shift from the screen centre (fraction of its size). */
  readonly centreShiftX: number;
  readonly centreShiftY: number;
}

const DESKTOP_FRAMING: ViewportFraming = {
  kind: 'desktop',
  fovDeg: 45,
  maxRadius: MAX_RADIUS,
  valleyTheta: DEFAULT_VALLEY_THETA,
  valleyPhi: DEFAULT_VALLEY_PHI,
  valleyRadius: DEFAULT_VALLEY_RADIUS,
  valleyTargetX: DEFAULT_VALLEY_TARGET_X,
  valleyTargetZ: DEFAULT_VALLEY_TARGET_Z,
  centreShiftX: 0,
  centreShiftY: 0,
};

const PHONE_PORTRAIT_FRAMING: ViewportFraming = {
  kind: 'phone-portrait',
  fovDeg: 60,
  maxRadius: 680,
  valleyTheta: Math.PI,
  valleyPhi: 0.62,
  valleyRadius: 580,
  valleyTargetX: 0,
  valleyTargetZ: -18,
  centreShiftX: 0,
  centreShiftY: -0.12,
};

const PHONE_LANDSCAPE_FRAMING: ViewportFraming = {
  kind: 'phone-landscape',
  fovDeg: 45,
  maxRadius: MAX_RADIUS,
  valleyTheta: DEFAULT_VALLEY_THETA,
  valleyPhi: DEFAULT_VALLEY_PHI,
  valleyRadius: DEFAULT_VALLEY_RADIUS,
  valleyTargetX: DEFAULT_VALLEY_TARGET_X,
  valleyTargetZ: DEFAULT_VALLEY_TARGET_Z,
  centreShiftX: -0.17,
  centreShiftY: 0.04,
};

export function framingForViewport(width: number, height: number): ViewportFraming {
  if (height > width && width <= 760) return PHONE_PORTRAIT_FRAMING;
  if (width > height && height <= 520) return PHONE_LANDSCAPE_FRAMING;
  return DESKTOP_FRAMING;
}

function wrapAngleDelta(delta: number): number {
  let d = (delta + Math.PI) % (Math.PI * 2);
  if (d < 0) d += Math.PI * 2;
  return d - Math.PI;
}

function computeMeanTerrainY(heights: Float32Array): number {
  if (heights.length === 0) return 0;
  let sum = 0;
  const step = 17;
  let count = 0;
  for (let i = 0; i < heights.length; i += step) {
    sum += heights[i] ?? 0;
    count += 1;
  }
  return count > 0 ? sum / count : 0;
}

export function createCameraRig(
  domElement: HTMLElement,
  width: number,
  height: number,
  onYawChange: (yawRad: number) => void,
  options: CameraRigOptions = {},
): CameraRigHandle {
  const camera = new THREE.PerspectiveCamera(
    45,
    Math.max(1, width) / Math.max(1, height),
    0.5,
    1100,
  );

  // Current interpolated state
  const target = new THREE.Vector3(DEFAULT_VALLEY_TARGET_X, 10, DEFAULT_VALLEY_TARGET_Z);
  let radius = DEFAULT_VALLEY_RADIUS;
  let theta = DEFAULT_VALLEY_THETA;
  let phi = DEFAULT_VALLEY_PHI;

  // Damped goal state
  const goalTarget = target.clone();
  let goalRadius = radius;
  let goalTheta = theta;
  let goalPhi = phi;

  // Dynamic Sector Bookmark poses updated from FactionView
  const bookmarks: Record<SectorBookmark, CameraBookmarkPose> = {
    friendly: {
      target: new THREE.Vector3(0, 10, -76),
      radius: 112,
      theta: Math.PI - 0.24,
      phi: 0.88,
    },
    valley: {
      target: new THREE.Vector3(DEFAULT_VALLEY_TARGET_X, 10, DEFAULT_VALLEY_TARGET_Z),
      radius: DEFAULT_VALLEY_RADIUS,
      theta: DEFAULT_VALLEY_THETA,
      phi: DEFAULT_VALLEY_PHI,
    },
    target: {
      target: new THREE.Vector3(0, 10, 72),
      radius: 132,
      theta: Math.PI - 0.22,
      phi: 0.86,
    },
  };

  let latestView: FactionView | null = null;
  let framing: ViewportFraming = DESKTOP_FRAMING;
  let meanTerrainY = 10;

  const clampRadius = (value: number): number =>
    Math.max(MIN_RADIUS, Math.min(framing.maxRadius, value));

  /**
   * Applies the framing for a viewport size. When the kind of viewport changes (first layout,
   * or the phone is turned), the camera returns to the Whole-Valley view for the new shape.
   */
  const applyViewport = (viewWidth: number, viewHeight: number): void => {
    const w = Math.max(1, viewWidth);
    const h = Math.max(1, viewHeight);
    viewportHeight = h;
    const next = framingForViewport(w, h);
    const kindChanged = next.kind !== framing.kind;
    framing = next;
    camera.aspect = w / h;
    camera.fov = next.fovDeg;
    if (next.centreShiftX !== 0 || next.centreShiftY !== 0) {
      camera.setViewOffset(w, h, -next.centreShiftX * w, -next.centreShiftY * h, w, h);
    } else {
      camera.clearViewOffset();
    }
    camera.updateProjectionMatrix();

    const valley = bookmarks.valley;
    valley.target.set(next.valleyTargetX, meanTerrainY, next.valleyTargetZ);
    valley.radius = next.valleyRadius;
    valley.theta = next.valleyTheta;
    valley.phi = next.valleyPhi;
    if (kindChanged) {
      target.copy(valley.target);
      radius = valley.radius;
      theta = valley.theta;
      phi = valley.phi;
      snapGoalToCurrent();
      updateCameraTransform();
    }
  };

  // Touch: two fingers pinch to zoom, drag to slide the view over the Battlefield and twist to
  // turn it, as on a map. One finger keeps the mouse rules (off-map drag orbits).
  interface TwoFingerSample {
    readonly distance: number;
    readonly midX: number;
    readonly midY: number;
    readonly angle: number;
  }
  const touchPoints = new Map<number, { x: number; y: number }>();
  let lastPinch: TwoFingerSample | null = null;
  let viewportHeight = Math.max(1, height);

  const readPinch = (): TwoFingerSample | null => {
    if (touchPoints.size < 2) return null;
    const [a, b] = [...touchPoints.values()] as [{ x: number; y: number }, { x: number; y: number }];
    return {
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
      angle: Math.atan2(b.y - a.y, b.x - a.x),
    };
  };

  const applyTwoFingerMove = (prev: TwoFingerSample, next: TwoFingerSample): void => {
    radius = clampRadius((radius * prev.distance) / next.distance);
    theta += wrapAngleDelta(next.angle - prev.angle);

    // Slide the look-at point so the ground follows the fingers.
    const metersPerPixel =
      (2 * radius * Math.tan((camera.fov * Math.PI) / 360)) / viewportHeight;
    const dx = (next.midX - prev.midX) * metersPerPixel;
    const dy = ((next.midY - prev.midY) * metersPerPixel) / Math.max(0.35, Math.cos(phi));
    const sinT = Math.sin(theta);
    const cosT = Math.cos(theta);
    target.x = Math.max(-PAN_LIMIT, Math.min(PAN_LIMIT, target.x - cosT * dx - sinT * dy));
    target.z = Math.max(-PAN_LIMIT, Math.min(PAN_LIMIT, target.z + sinT * dx - cosT * dy));
  };

  let isDragging = false;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let lastEmittedYaw = Number.NaN;
  let activeDampingRate = DAMPING_RATE;

  const updateCameraTransform = (): void => {
    const sinPhi = Math.sin(phi);
    camera.position.set(
      target.x + radius * sinPhi * Math.sin(theta),
      target.y + radius * Math.cos(phi),
      target.z + radius * sinPhi * Math.cos(theta),
    );
    camera.lookAt(target);
    camera.getWorldDirection(FORWARD_SCRATCH);
    const yawRad = Math.atan2(FORWARD_SCRATCH.x, -FORWARD_SCRATCH.z);
    if (!Number.isFinite(lastEmittedYaw) || Math.abs(yawRad - lastEmittedYaw) > 1e-4) {
      lastEmittedYaw = yawRad;
      onYawChange(yawRad);
    }
  };

  const snapGoalToCurrent = (): void => {
    goalTarget.copy(target);
    goalRadius = radius;
    goalTheta = theta;
    goalPhi = phi;
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') {
      touchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const pinch = readPinch();
      if (pinch) {
        if (options.isCinematicActive?.() === true) {
          options.onManualOverride?.();
        }
        snapGoalToCurrent();
        isDragging = true;
        lastPinch = pinch;
        return;
      }
    }
    const cinematicActive = options.isCinematicActive?.() === true;
    const isExplicitOrbit = event.button === 2 || (event.button === 0 && event.altKey);
    const isCinematicDragOrbit = cinematicActive && event.button === 0;
    const isOffDioramaOrbit =
      event.button === 0 &&
      !event.altKey &&
      options.isOffDiorama !== undefined &&
      options.isOffDiorama(event.clientX, event.clientY);

    if (!isExplicitOrbit && !isOffDioramaOrbit && !isCinematicDragOrbit) return;

    if (cinematicActive) {
      options.onManualOverride?.();
    }
    snapGoalToCurrent();
    isDragging = true;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') {
      const point = touchPoints.get(event.pointerId);
      if (point) {
        point.x = event.clientX;
        point.y = event.clientY;
      }
      const pinch = readPinch();
      if (pinch) {
        if (lastPinch) applyTwoFingerMove(lastPinch, pinch);
        lastPinch = pinch;
        snapGoalToCurrent();
        updateCameraTransform();
        return;
      }
    }
    if (!isDragging) return;
    const dx = event.clientX - lastPointerX;
    const dy = event.clientY - lastPointerY;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;

    theta -= dx * 0.006;
    phi = Math.max(MIN_PHI, Math.min(MAX_PHI, phi - dy * 0.005));
    goalTheta = theta;
    goalPhi = phi;
    updateCameraTransform();
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') {
      touchPoints.delete(event.pointerId);
      lastPinch = null;
    }
    isDragging = false;
  };

  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    if (options.isCinematicActive?.() === true) {
      options.onManualOverride?.();
      snapGoalToCurrent();
    }
    goalRadius = clampRadius(goalRadius + event.deltaY * 0.18);
    radius = goalRadius;
    updateCameraTransform();
  };

  const onContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  domElement.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  domElement.addEventListener('wheel', onWheel, { passive: false });
  domElement.addEventListener('contextmenu', onContextMenu);

  applyViewport(width, height);
  updateCameraTransform();

  return {
    camera,

    syncFromView(view: FactionView): void {
      const firstSync = latestView === null;
      latestView = view;

      const meanY = computeMeanTerrainY(view.terrain.heights);
      meanTerrainY = meanY;
      bookmarks.valley.target.set(framing.valleyTargetX, meanY, framing.valleyTargetZ);

      const aliveFriendly = view.friendlyUnits.filter((u) => !u.destroyed);
      if (aliveFriendly.length > 0) {
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (const u of aliveFriendly) {
          sx += u.position.x;
          sy += u.position.y;
          sz += u.position.z;
        }
        bookmarks.friendly.target.set(
          sx / aliveFriendly.length,
          sy / aliveFriendly.length,
          sz / aliveFriendly.length,
        );
      }

      if (view.intel.originZones.length > 0) {
        const latestOrigin = view.intel.originZones[view.intel.originZones.length - 1]!;
        bookmarks.target.target.set(latestOrigin.center.x, meanY, latestOrigin.center.z);
      } else if (view.intel.deploymentZone) {
        bookmarks.target.target.set(
          view.intel.deploymentZone.center.x,
          meanY,
          view.intel.deploymentZone.center.z,
        );
      } else {
        bookmarks.target.target.set(0, meanY, 72);
      }

      if (firstSync) {
        target.copy(bookmarks.valley.target);
        goalTarget.copy(bookmarks.valley.target);
        updateCameraTransform();
      }
    },

    focus(focusTarget: CameraFocusTarget): void {
      activeDampingRate = DAMPING_RATE;
      if (focusTarget.kind === 'bookmark') {
        const pose = bookmarks[focusTarget.bookmark];
        goalTarget.copy(pose.target);
        goalRadius = pose.radius;
        goalTheta = pose.theta;
        goalPhi = pose.phi;
      } else if (focusTarget.kind === 'world_point') {
        goalTarget.set(focusTarget.position.x, target.y, focusTarget.position.z);
      } else if (focusTarget.kind === 'unit' && latestView) {
        const u = latestView.friendlyUnits.find((item) => item.id === focusTarget.unitId);
        if (u) {
          goalTarget.set(u.position.x, u.position.y, u.position.z);
          goalRadius = Math.min(goalRadius, 105);
        }
      } else if (focusTarget.kind === 'intel' && latestView) {
        const dz = latestView.intel.deploymentZone;
        if (dz && dz.id === focusTarget.intelId) {
          goalTarget.set(dz.center.x, bookmarks.target.target.y, dz.center.z);
          goalRadius = 132;
        } else {
          const oz = latestView.intel.originZones.find((z) => z.id === focusTarget.intelId);
          if (oz) {
            goalTarget.set(oz.center.x, bookmarks.target.target.y, oz.center.z);
            goalRadius = 115;
          } else {
            const ic = latestView.intel.impactContacts.find((c) => c.id === focusTarget.intelId);
            if (ic) {
              goalTarget.set(ic.position.x, ic.position.y, ic.position.z);
              goalRadius = 95;
            } else {
              const wreck = latestView.destroyedWrecks.find((w) => w.id === focusTarget.intelId);
              if (wreck) {
                goalTarget.set(wreck.position.x, wreck.position.y, wreck.position.z);
                goalRadius = 95;
              }
            }
          }
        }
      }
    },

    getPose(): CameraSphericalPose {
      return {
        target: { x: target.x, y: target.y, z: target.z },
        radius,
        theta,
        phi,
      };
    },

    setGoalPose(pose: CameraSphericalPose, dampingRate = DAMPING_RATE): void {
      goalTarget.set(pose.target.x, pose.target.y, pose.target.z);
      goalRadius = clampRadius(pose.radius);
      goalTheta = pose.theta;
      goalPhi = Math.max(MIN_PHI, Math.min(MAX_PHI, pose.phi));
      activeDampingRate = dampingRate;
    },

    tick(dtSec: number): void {
      if (isDragging || dtSec <= 0) return;

      const dTheta = wrapAngleDelta(goalTheta - theta);
      const dPhi = goalPhi - phi;
      const dRadius = goalRadius - radius;
      const dTargetSq = target.distanceToSquared(goalTarget);

      if (
        dTargetSq < 1e-4 &&
        Math.abs(dRadius) < 1e-3 &&
        Math.abs(dTheta) < 1e-4 &&
        Math.abs(dPhi) < 1e-4
      ) {
        return;
      }

      const alpha = 1 - Math.exp(-activeDampingRate * dtSec);
      target.lerp(goalTarget, alpha);
      radius += dRadius * alpha;
      theta += dTheta * alpha;
      phi += dPhi * alpha;
      updateCameraTransform();
    },

    cancelTransition(): void {
      activeDampingRate = DAMPING_RATE;
      snapGoalToCurrent();
    },

    resize(nextWidth: number, nextHeight: number): void {
      applyViewport(nextWidth, nextHeight);
    },

    dispose(): void {
      domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      domElement.removeEventListener('wheel', onWheel);
      domElement.removeEventListener('contextmenu', onContextMenu);
    },
  };
}
