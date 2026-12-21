import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  applyLightingMood,
  LIGHTING_MOODS,
  lightingMoodForSeed,
  MIN_SUN_ELEVATION_DEG,
  SUN_DISTANCE_METERS,
  sunPositionForMood,
  type MoodLights,
} from '../../src/render/lighting-mood';
import {
  createRimLight,
  createWarTableBackdropTexture,
  LOOK_TONE_MAPPING,
  LOOK_TONE_MAPPING_EXPOSURE,
} from '../../src/render/look';
import { createMatch } from '../../src/sim';

const moodById = (id: string) => LIGHTING_MOODS.find((mood) => mood.id === id)!;

const makeLights = (): MoodLights => {
  const sun = new THREE.DirectionalLight();
  return { hemi: new THREE.HemisphereLight(), sun, rim: createRimLight(sun.position) };
};

describe('Lighting Moods (issue #86, pure, zero WebGL)', () => {
  it('offers three moods: Clear day, Overcast morning and Golden dusk', () => {
    expect(LIGHTING_MOODS.map((mood) => mood.label)).toEqual([
      'Clear day',
      'Overcast morning',
      'Golden dusk',
    ]);
  });

  it('picks the same mood for the same seed, every time', () => {
    for (const seed of [0, 1, 33, 34, 58, 123456, 0xffffffff]) {
      expect(lightingMoodForSeed(seed)).toBe(lightingMoodForSeed(seed));
    }
    // Pinned so an accidental change to the hash shows up as a failure, not a silent re-deal.
    expect([33, 34, 35, 36, 37, 38].map((seed) => lightingMoodForSeed(seed).id)).toEqual([
      'overcast_morning',
      'clear_day',
      'golden_dusk',
      'golden_dusk',
      'clear_day',
      'golden_dusk',
    ]);
  });

  it('deals the three moods in roughly equal shares across seeds', () => {
    const counts = new Map<string, number>();
    const total = 3000;
    for (let seed = 0; seed < total; seed += 1) {
      const id = lightingMoodForSeed(seed).id;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    expect(counts.size).toBe(3);
    for (const count of counts.values()) {
      expect(count).toBeGreaterThan(total * 0.28);
      expect(count).toBeLessThan(total * 0.39);
    }
  });

  it('still returns a mood for a seed that is not a finite number', () => {
    expect(LIGHTING_MOODS).toContain(lightingMoodForSeed(Number.NaN));
  });

  it('reads the seed without touching the match: outcomes are identical with or without it', () => {
    const play = (peek: boolean) => {
      const engine = createMatch({ seed: 34 });
      const view = engine.getFactionView('north');
      if (peek) lightingMoodForSeed(view.seed);
      const result = engine.dispatch('north', {
        type: 'fire',
        unitId: view.friendlyUnits[0]!.id,
        aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 60 },
      });
      if (peek) lightingMoodForSeed(view.seed);
      return JSON.stringify([result.ok && result.timeline.events, engine.getFactionView('north').wind]);
    };
    expect(play(true)).toBe(play(false));
  });

  it('keeps Clear day on the exact light and backdrop values approved in #62', () => {
    const clear = moodById('clear_day');
    const lights = makeLights();
    applyLightingMood(lights, clear);
    expect(lights.sun.position.x).toBeCloseTo(110, 6);
    expect(lights.sun.position.y).toBeCloseTo(175, 6);
    expect(lights.sun.position.z).toBeCloseTo(-80, 6);
    expect(lights.sun.color.getHexString()).toBe('fff6e5');
    expect(lights.sun.intensity).toBe(1.45);
    expect(lights.hemi.color.getHexString()).toBe('d8e6f5');
    expect(lights.hemi.groundColor.getHexString()).toBe('2a332b');
    expect(lights.hemi.intensity).toBe(0.85);
    expect(lights.rim.color.getHexString()).toBe('a9c4ff');
    expect(lights.rim.intensity).toBe(0.42);
    expect(clear.backdropBase).toBe('#131b26');

    const moodBackdrop = createWarTableBackdropTexture(clear);
    const baseBackdrop = createWarTableBackdropTexture();
    expect(Array.from(moodBackdrop.image.data as Uint8Array)).toEqual(
      Array.from(baseBackdrop.image.data as Uint8Array),
    );
    moodBackdrop.dispose();
    baseBackdrop.dispose();
  });

  it('never drops the sun below 30 degrees and keeps it at the shadow camera distance', () => {
    expect(MIN_SUN_ELEVATION_DEG).toBe(30);
    for (const mood of LIGHTING_MOODS) {
      expect(mood.sunElevationDeg).toBeGreaterThanOrEqual(MIN_SUN_ELEVATION_DEG);
      expect(mood.sunElevationDeg).toBeLessThan(90);
      const position = sunPositionForMood(mood);
      expect(position.length()).toBeCloseTo(SUN_DISTANCE_METERS, 6);
      expect(position.y).toBeGreaterThan(0);
    }
  });

  it('keeps the rim light shadowless, opposite the sun and below it in every mood', () => {
    const lights = makeLights();
    for (const mood of LIGHTING_MOODS) {
      applyLightingMood(lights, mood);
      expect(lights.rim.castShadow).toBe(false);
      expect(Math.sign(lights.rim.position.x)).toBe(-Math.sign(lights.sun.position.x));
      expect(Math.sign(lights.rim.position.z)).toBe(-Math.sign(lights.sun.position.z));
      expect(lights.rim.position.y).toBeGreaterThan(0);
      expect(lights.rim.position.y).toBeLessThan(lights.sun.position.y);
      expect(lights.rim.intensity).toBeLessThan(0.6);
    }
  });

  it('retunes the same light objects in place when the mood changes', () => {
    const lights = makeLights();
    const { hemi, sun, rim } = lights;
    applyLightingMood(lights, moodById('clear_day'));
    const clearSun = sun.position.clone();
    applyLightingMood(lights, moodById('golden_dusk'));
    expect(lights.hemi).toBe(hemi);
    expect(lights.sun).toBe(sun);
    expect(lights.rim).toBe(rim);
    expect(sun.position.equals(clearSun)).toBe(false);
    expect(sun.color.getHexString()).toBe(moodById('golden_dusk').sunColor.slice(1));
  });

  it('keeps every backdrop a dark war-table gradient, lit at the centre', () => {
    for (const mood of LIGHTING_MOODS) {
      const texture = createWarTableBackdropTexture(mood);
      const data = texture.image.data as Uint8Array;
      const size = texture.image.width;
      const px = (x: number, y: number): number => {
        const i = (y * size + x) * 4;
        return data[i]! + data[i + 1]! + data[i + 2]!;
      };
      expect(px(size / 2, size / 2)).toBeGreaterThan(px(2, 2) + 40);
      let brightest = 0;
      for (let i = 0; i < data.length; i += 1) {
        if (i % 4 !== 3 && data[i]! > brightest) brightest = data[i]!;
      }
      expect(brightest).toBeLessThan(80);
      expect(new THREE.Color(mood.backdropBase).getHSL({ h: 0, s: 0, l: 0 }).l).toBeLessThan(0.15);
      texture.dispose();
    }
  });

  it('gives each mood a distinct backdrop and sun', () => {
    const backdrops = new Set(LIGHTING_MOODS.map((mood) => mood.backdropCenter.join(',')));
    const suns = new Set(
      LIGHTING_MOODS.map((mood) => `${mood.sunColor}@${mood.sunAzimuthDeg},${mood.sunElevationDeg}`),
    );
    expect(backdrops.size).toBe(LIGHTING_MOODS.length);
    expect(suns.size).toBe(LIGHTING_MOODS.length);
  });

  it('shares one tone mapper and exposure across moods, so overlay colours cannot drift', () => {
    // Moods carry no tone-mapping or exposure field: the renderer keeps the #62 constants.
    expect(LOOK_TONE_MAPPING).toBe(THREE.ACESFilmicToneMapping);
    expect(LOOK_TONE_MAPPING_EXPOSURE).toBe(1.0);
    for (const mood of LIGHTING_MOODS) {
      expect(Object.keys(mood).some((key) => /tone|exposure/i.test(key))).toBe(false);
    }
  });
});
