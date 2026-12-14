import * as THREE from 'three';
import type { CameraFocusTarget } from '../contracts/client';

export interface CameraRigHandle {
  readonly camera: THREE.PerspectiveCamera;
  focus(target: CameraFocusTarget): void;
  resize(width: number, height: number): void;
  dispose(): void;
}

const FORWARD_SCRATCH = new THREE.Vector3();

export function createCameraRig(
  domElement: HTMLElement,
  width: number,
  height: number,
  onYawChange: (yawRad: number) => void,
): CameraRigHandle {
  const camera = new THREE.PerspectiveCamera(45, Math.max(1, width) / Math.max(1, height), 0.5, 900);

  const target = new THREE.Vector3(0, 0, -25);
  let radius = 190;
  let theta = 0.62; // Orbit angle around Y
  let phi = 0.92; // Polar angle from +Y

  let isDragging = false;
  let lastPointerX = 0;
  let lastPointerY = 0;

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
    onYawChange(yawRad);
  };

  const onPointerDown = (event: PointerEvent): void => {
    const isOrbitButton = event.button === 2 || (event.button === 0 && event.altKey);
    if (!isOrbitButton) return;
    isDragging = true;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!isDragging) return;
    const dx = event.clientX - lastPointerX;
    const dy = event.clientY - lastPointerY;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;

    theta -= dx * 0.006;
    phi = Math.max(0.28, Math.min(1.38, phi - dy * 0.005));
    updateCameraTransform();
  };

  const onPointerUp = (): void => {
    isDragging = false;
  };

  const onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    radius = Math.max(60, Math.min(340, radius + event.deltaY * 0.18));
    updateCameraTransform();
  };

  const onContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  domElement.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  domElement.addEventListener('wheel', onWheel, { passive: false });
  domElement.addEventListener('contextmenu', onContextMenu);

  updateCameraTransform();

  return {
    camera,

    focus(focusTarget: CameraFocusTarget): void {
      if (focusTarget.kind === 'bookmark') {
        if (focusTarget.bookmark === 'friendly') {
          target.set(0, 0, -75);
          radius = 95;
        } else if (focusTarget.bookmark === 'target') {
          target.set(0, 0, 55);
          radius = 120;
        } else {
          target.set(0, 0, -15);
          radius = 195;
        }
        updateCameraTransform();
      } else if (focusTarget.kind === 'world_point') {
        target.set(focusTarget.position.x, 0, focusTarget.position.z);
        updateCameraTransform();
      }
    },

    resize(nextWidth: number, nextHeight: number): void {
      camera.aspect = Math.max(1, nextWidth) / Math.max(1, nextHeight);
      camera.updateProjectionMatrix();
    },

    dispose(): void {
      domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      domElement.removeEventListener('wheel', onWheel);
      domElement.removeEventListener('contextmenu', onContextMenu);
    },
  };
}
