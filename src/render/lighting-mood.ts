import * as THREE from 'three';

/**
 * Lighting Moods (issue #86): a per-match cosmetic preset that shifts the backdrop, the sun's
 * direction and warmth, the sky/ground fill and the rim light.
 *
 * The mood is picked from an integer hash of the match seed, entirely inside `src/render/`. It
 * never draws from the sim PRNG, so match determinism is untouched: the seed is only read.
 * Tone mapping and exposure are the same in every mood, and intel overlays opt out of tone
 * mapping and scene light (see `look.ts`), so their colours are identical across moods.
 */

export type LightingMoodId = 'clear_day' | 'overcast_morning' | 'golden_dusk';

type Rgb8 = readonly [number, number, number];

export interface LightingMood {
  readonly id: LightingMoodId;
  /** Player-facing name (GLOSSARY: Lighting Mood). */
  readonly label: string;
  readonly sunColor: string;
  readonly sunIntensity: number;
  /** Compass bearing the sunlight comes from, clockwise from North (`-Z`), in degrees. */
  readonly sunAzimuthDeg: number;
  /** Sun height above the horizon in degrees. Never below `MIN_SUN_ELEVATION_DEG`. */
  readonly sunElevationDeg: number;
  readonly skyColor: string;
  readonly groundColor: string;
  readonly hemiIntensity: number;
  readonly rimColor: string;
  readonly rimIntensity: number;
  /** Flat clear colour behind the gradient. */
  readonly backdropBase: string;
  /** sRGB 8-bit centre and edge of the war-table gradient. */
  readonly backdropCenter: Rgb8;
  readonly backdropEdge: Rgb8;
}

/**
 * Low suns lengthen shadows until they swallow units and markers in the valleys, so no mood may
 * go below this.
 */
export const MIN_SUN_ELEVATION_DEG = 30;

/**
 * Distance from the map centre to the sun light. Fixed across moods so the shadow camera
 * (near 20, far 480, +-160 m) keeps covering the whole 256 m battlefield at every sun angle.
 */
export const SUN_DISTANCE_METERS = Math.hypot(110, 175, -80);

/** The #62 base look, kept value for value: its sun sat at (110, 175, -80). */
const CLEAR_DAY: LightingMood = {
  id: 'clear_day',
  label: 'Clear day',
  sunColor: '#fff6e5',
  sunIntensity: 1.45,
  sunAzimuthDeg: THREE.MathUtils.radToDeg(Math.atan2(110, 80)),
  sunElevationDeg: THREE.MathUtils.radToDeg(Math.asin(175 / SUN_DISTANCE_METERS)),
  skyColor: '#d8e6f5',
  groundColor: '#2a332b',
  hemiIntensity: 0.85,
  rimColor: '#a9c4ff',
  rimIntensity: 0.42,
  backdropBase: '#131b26',
  backdropCenter: [0x22, 0x2e, 0x3d],
  backdropEdge: [0x0a, 0x0f, 0x16],
};

/** High, weak, grey-white sun under cloud: soft shadows and a strong even fill. */
const OVERCAST_MORNING: LightingMood = {
  id: 'overcast_morning',
  label: 'Overcast morning',
  sunColor: '#e4ebf2',
  sunIntensity: 0.9,
  sunAzimuthDeg: 100,
  sunElevationDeg: 62,
  skyColor: '#dfe6ee',
  groundColor: '#3a403c',
  hemiIntensity: 1.25,
  rimColor: '#c2cedd',
  rimIntensity: 0.3,
  backdropBase: '#181c21',
  backdropCenter: [0x2c, 0x32, 0x39],
  backdropEdge: [0x0d, 0x10, 0x13],
};

/** Low amber sun from the west with a cool blue fill and rim. */
const GOLDEN_DUSK: LightingMood = {
  id: 'golden_dusk',
  label: 'Golden dusk',
  sunColor: '#ffc27a',
  sunIntensity: 1.7,
  sunAzimuthDeg: 292,
  sunElevationDeg: 34,
  skyColor: '#c9cfee',
  groundColor: '#33292a',
  hemiIntensity: 0.92,
  rimColor: '#8fa6ff',
  rimIntensity: 0.5,
  backdropBase: '#1b151c',
  backdropCenter: [0x38, 0x29, 0x30],
  backdropEdge: [0x0f, 0x0b, 0x12],
};

export const LIGHTING_MOODS: readonly LightingMood[] = [CLEAR_DAY, OVERCAST_MORNING, GOLDEN_DUSK];

/**
 * murmur3's 32-bit finaliser. A local integer hash, deliberately not the sim PRNG: neighbouring
 * seeds (33, 34, 35...) land on unrelated moods, and nothing here advances any random stream.
 */
function hashSeed(seed: number): number {
  let h = (Math.trunc(seed) ^ 0x86c0ffee) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** The Lighting Mood of a match, a pure function of its seed. */
export function lightingMoodForSeed(seed: number): LightingMood {
  const safeSeed = Number.isFinite(seed) ? seed : 0;
  return LIGHTING_MOODS[hashSeed(safeSeed) % LIGHTING_MOODS.length]!;
}

/** World position of the sun light for a mood (North is `-Z`, East is `+X`). */
export function sunPositionForMood(mood: LightingMood, out = new THREE.Vector3()): THREE.Vector3 {
  const azimuth = THREE.MathUtils.degToRad(mood.sunAzimuthDeg);
  const elevation = THREE.MathUtils.degToRad(mood.sunElevationDeg);
  const ground = Math.cos(elevation) * SUN_DISTANCE_METERS;
  return out.set(
    Math.sin(azimuth) * ground,
    Math.sin(elevation) * SUN_DISTANCE_METERS,
    -Math.cos(azimuth) * ground,
  );
}

export interface MoodLights {
  readonly hemi: THREE.HemisphereLight;
  readonly sun: THREE.DirectionalLight;
  readonly rim: THREE.DirectionalLight;
}

/**
 * Retunes the existing lights to a mood. Lights are updated in place (never re-created), so a
 * mood change on New Match adds no scene objects and no shadow map.
 */
export function applyLightingMood(lights: MoodLights, mood: LightingMood): void {
  lights.hemi.color.set(mood.skyColor);
  lights.hemi.groundColor.set(mood.groundColor);
  lights.hemi.intensity = mood.hemiIntensity;

  lights.sun.color.set(mood.sunColor);
  lights.sun.intensity = mood.sunIntensity;
  sunPositionForMood(mood, lights.sun.position);

  lights.rim.color.set(mood.rimColor);
  lights.rim.intensity = mood.rimIntensity;
  placeRimLight(lights.rim, lights.sun.position);
}

/** Opposite the sun in azimuth and much lower, so the rim grazes ridges from behind. */
export function placeRimLight(rim: THREE.DirectionalLight, sunPosition: THREE.Vector3): void {
  rim.position.set(-sunPosition.x, sunPosition.y * 0.32, -sunPosition.z);
}
