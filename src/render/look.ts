import * as THREE from 'three';
import { placeRimLight } from './lighting-mood';

/**
 * Look pass (issue #62): tone mapping, war-table backdrop, rim light, and the rule that keeps
 * intel colours exact.
 *
 * Colour carries gameplay information here, so the tone mapper was picked by measuring which one
 * keeps today's terrain palette closest (docs in the #62 PR): ACES Filmic at exposure 1.0 moved
 * the mean terrain colour by about 4/255, while Khronos PBR Neutral, whose toe subtracts a fixed
 * 0.04 from linear colour, darkened this deliberately dark palette by about 19/255 and pushed
 * saturation from 0.25 to 0.40. The tactical overlays opt out of tone mapping altogether.
 */

export const LOOK_TONE_MAPPING: THREE.ToneMapping = THREE.ACESFilmicToneMapping;
export const LOOK_TONE_MAPPING_EXPOSURE = 1.0;

const BACKDROP_CENTER_SRGB: readonly [number, number, number] = [0x22, 0x2e, 0x3d];
const BACKDROP_EDGE_SRGB: readonly [number, number, number] = [0x0a, 0x0f, 0x16];
const BACKDROP_SIZE = 256;

/** sRGB 8-bit centre and edge of the gradient; a Lighting Mood (#86) supplies its own pair. */
export interface BackdropPalette {
  readonly backdropCenter: readonly [number, number, number];
  readonly backdropEdge: readonly [number, number, number];
}

/**
 * Subtle radial "war-table" gradient: a slightly lit centre falling off to a dark vignette.
 * Built procedurally (no DOM canvas) and dithered by one 8-bit step so the dark ramp does not
 * band. As an sRGB `scene.background` texture it is drawn screen-aligned and is not tone mapped.
 */
export function createWarTableBackdropTexture(
  palette: BackdropPalette = { backdropCenter: BACKDROP_CENTER_SRGB, backdropEdge: BACKDROP_EDGE_SRGB },
): THREE.DataTexture {
  const center = palette.backdropCenter;
  const edge = palette.backdropEdge;
  const data = new Uint8Array(BACKDROP_SIZE * BACKDROP_SIZE * 4);
  const half = (BACKDROP_SIZE - 1) / 2;
  let seed = 0x9e3779b9;
  const dither = (): number => {
    // xorshift32: deterministic, so the texture is identical on every load.
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) / 0xffffffff - 0.5) * 1.6;
  };
  for (let y = 0; y < BACKDROP_SIZE; y += 1) {
    for (let x = 0; x < BACKDROP_SIZE; x += 1) {
      // Centre sits slightly above the middle, where the diorama is framed.
      const dx = (x - half) / half;
      const dy = (y - half * 1.1) / half;
      const r = Math.min(1, Math.hypot(dx, dy * 1.15) / 1.25);
      const t = r * r * (3 - 2 * r);
      const i = (y * BACKDROP_SIZE + x) * 4;
      const n = dither();
      for (let c = 0; c < 3; c += 1) {
        const v = center[c]! + (edge[c]! - center[c]!) * t;
        data[i + c] = Math.max(0, Math.min(255, Math.round(v + n)));
      }
      data[i + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, BACKDROP_SIZE, BACKDROP_SIZE, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Cool back-rim light opposite the sun so ridgelines and vehicle silhouettes separate from dark
 * ground. It casts no shadow (no second shadow map).
 */
export function createRimLight(sunPosition: THREE.Vector3): THREE.DirectionalLight {
  const rim = new THREE.DirectionalLight('#a9c4ff', 0.42);
  rim.name = 'rim-light';
  placeRimLight(rim, sunPosition);
  rim.castShadow = false;
  return rim;
}

/**
 * Opts every material under `root` out of tone mapping so intel and tactical overlay colours
 * (Origin Zones, Impact Contacts, Deployment Zone, scoot rings, aim arc) reach the screen
 * exactly as authored. Safe to call repeatedly: it only touches materials that still have
 * `toneMapped` set, so it also catches overlay materials created after mount. Returns how many
 * materials it changed.
 */
export function excludeFromToneMapping(root: THREE.Object3D): number {
  let changed = 0;
  root.traverse((obj) => {
    const material = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (!material) return;
    for (const mat of Array.isArray(material) ? material : [material]) {
      if (mat.toneMapped) {
        mat.toneMapped = false;
        mat.needsUpdate = true;
        changed += 1;
      }
    }
  });
  return changed;
}
