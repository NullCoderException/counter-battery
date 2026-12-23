// @vitest-environment jsdom
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BATTLEFIELD_CONFIG } from '../../src/contracts/sim';
import { createCameraRig, framingForViewport } from '../../src/render/camera-rig';
import { createMatch } from '../../src/sim';

function touch(type: string, pointerId: number, clientX: number, clientY: number): MouseEvent {
  const event = new MouseEvent(type, { button: 0, clientX, clientY });
  Object.defineProperty(event, 'pointerType', { value: 'touch' });
  Object.defineProperty(event, 'pointerId', { value: pointerId });
  return event;
}

function mountRig(width: number, height: number) {
  const canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  const rig = createCameraRig(canvas, width, height, () => {});
  const view = createMatch({ seed: 303, archetype: 'rolling_highlands' }).getFactionView('north');
  rig.syncFromView(view);
  return { canvas, rig, view };
}

describe('Camera rig on a phone', () => {
  it('picks a framing from the viewport shape, matching the HUD media queries', () => {
    expect(framingForViewport(1280, 720).kind).toBe('desktop');
    expect(framingForViewport(1440, 900).kind).toBe('desktop');
    expect(framingForViewport(820, 1180).kind).toBe('desktop'); // tablet portrait
    expect(framingForViewport(390, 844).kind).toBe('phone-portrait');
    expect(framingForViewport(844, 390).kind).toBe('phone-landscape');
  });

  it('keeps the desktop Whole-Valley view unchanged', () => {
    const { rig, canvas } = mountRig(1280, 720);
    expect(rig.camera.fov).toBe(45);
    expect(rig.camera.view).toBeNull();
    expect(rig.getPose().radius).toBe(330);
    rig.dispose();
    canvas.remove();
  });

  it('fits the whole Battlefield across a portrait phone, in the band the HUD leaves free', () => {
    const { rig, canvas, view } = mountRig(390, 844);
    rig.camera.updateMatrixWorld(true);
    const half = BATTLEFIELD_CONFIG.worldSizeMeters / 2;
    const y = rig.getPose().target.y;
    for (const [x, z] of [
      [-half, -half],
      [half, -half],
      [-half, half],
      [half, half],
    ] as const) {
      const ndc = new THREE.Vector3(x, y, z).project(rig.camera);
      expect(Math.abs(ndc.x)).toBeLessThan(1);
      // Top bar ends near 22% of the height, the battery cards start near 56%.
      const screenY = (1 - ndc.y) / 2;
      expect(screenY).toBeGreaterThan(0.2);
      expect(screenY).toBeLessThan(0.6);
    }
    expect(view.terrain.worldSizeMeters).toBe(BATTLEFIELD_CONFIG.worldSizeMeters);
    rig.dispose();
    canvas.remove();
  });

  it('returns to the Whole-Valley view for the new shape when the phone is turned', () => {
    const { rig, canvas } = mountRig(390, 844);
    rig.focus({ kind: 'bookmark', bookmark: 'friendly' });
    for (let i = 0; i < 60; i += 1) rig.tick(0.05);
    rig.resize(844, 390);
    expect(rig.getPose().radius).toBe(330);
    expect(rig.camera.fov).toBe(45);
    rig.dispose();
    canvas.remove();
  });

  it('pinches to zoom, and two fingers slide and turn the view', () => {
    const { rig, canvas } = mountRig(390, 844);
    const start = rig.getPose();

    // Pinch out: fingers 60 px apart spread to 180 px, so the camera comes three times closer.
    canvas.dispatchEvent(touch('pointerdown', 1, 165, 330));
    canvas.dispatchEvent(touch('pointerdown', 2, 225, 330));
    window.dispatchEvent(touch('pointermove', 1, 105, 330));
    window.dispatchEvent(touch('pointermove', 2, 285, 330));
    const zoomed = rig.getPose();
    expect(zoomed.radius).toBeCloseTo(start.radius / 3, 3);
    expect(zoomed.theta).toBeCloseTo(start.theta, 6);

    // Both fingers move down the screen: the ground follows, so the look-at point moves away
    // from the camera, which stands on the Player's -Z side looking toward +Z.
    window.dispatchEvent(touch('pointermove', 1, 105, 380));
    window.dispatchEvent(touch('pointermove', 2, 285, 380));
    const slid = rig.getPose();
    expect(slid.target.z).toBeGreaterThan(zoomed.target.z + 5);
    expect(slid.radius).toBeCloseTo(zoomed.radius, 3);

    // Both fingers move right: the look-at point moves to the camera's left (+X when facing +Z).
    window.dispatchEvent(touch('pointermove', 1, 155, 380));
    window.dispatchEvent(touch('pointermove', 2, 335, 380));
    expect(rig.getPose().target.x).toBeGreaterThan(slid.target.x + 5);

    // Twist a quarter turn about the midpoint.
    window.dispatchEvent(touch('pointermove', 1, 245, 290));
    window.dispatchEvent(touch('pointermove', 2, 245, 470));
    expect(Math.abs(rig.getPose().theta - slid.theta)).toBeCloseTo(Math.PI / 2, 2);

    window.dispatchEvent(touch('pointerup', 1, 245, 290));
    window.dispatchEvent(touch('pointerup', 2, 245, 470));

    // One finger alone on the map never moves the camera: it belongs to aiming.
    const settled = rig.getPose();
    canvas.dispatchEvent(touch('pointerdown', 3, 200, 330));
    window.dispatchEvent(touch('pointermove', 3, 260, 380));
    window.dispatchEvent(touch('pointerup', 3, 260, 380));
    expect(rig.getPose()).toEqual(settled);

    rig.dispose();
    canvas.remove();
  });
});
