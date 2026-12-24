import * as THREE from 'three';
import {
  BATTLEFIELD_CONFIG,
  MAX_BATTERY_UNITS,
  type DeploymentZoneIntel,
  type OriginZoneIntel,
} from '../contracts/sim';
import {
  ORIGIN_ZONE_COLORS,
  ORIGIN_ZONE_FRESHNESS_STYLE,
  sortOriginZonesByPriority,
} from './origin-zone-overlay';

/** One slot per opposing Unit: each Unit has at most one Origin Zone. */
export const MAX_SHADER_ORIGIN_ZONES = MAX_BATTERY_UNITS;
export const MAX_COMBINED_OVERLAY_ALPHA = 0.18;

export interface OriginZoneShaderSlot {
  readonly active: boolean;
  readonly centerX: number;
  readonly centerZ: number;
  readonly radiusMeters: number;
  readonly fillAlpha: number;
  readonly colorHex: string;
}

export interface TerrainShaderUniforms {
  readonly uContourMinorStep: { value: number };
  readonly uContourMajorStep: { value: number };
  readonly uContourMinorOpacity: { value: number };
  readonly uContourMajorOpacity: { value: number };
  readonly uContourColor: { value: THREE.Color };
  readonly uScorchColor: { value: THREE.Color };
  readonly uPlayableHalf: { value: number };
  readonly uDeployActive: { value: number };
  readonly uDeployCenter: { value: THREE.Vector2 };
  readonly uDeployRadius: { value: number };
  readonly uDeployColor: { value: THREE.Color };
  readonly uDeployAlpha: { value: number };
  /**
   * Up to `MAX_SHADER_ORIGIN_ZONES` active opposing Origin Zones ordered highest priority first
   * (MLRS over Howitzer over Radar Truck, fresher over staler):
   * - `uOriginGeom[i]`: `(centerX, centerZ, radiusMeters, fillAlpha)`
   * - `uOriginColor[i]`: linear RGB tint color
   */
  readonly uOriginGeom: { value: THREE.Vector4[] };
  readonly uOriginColor: { value: THREE.Color[] };
  /** Peak-to-peak brightness variation of the world-space grain (0.1 = ±5%). */
  readonly uGrainStrength: { value: number };
  /** Noise cells per metre for the fine and coarse grain octaves. */
  readonly uGrainFineScale: { value: number };
  readonly uGrainCoarseScale: { value: number };
}

export interface TerrainMaterialHandle {
  readonly material: THREE.MeshStandardMaterial;
  readonly uniforms: TerrainShaderUniforms;
  setDeploymentZone(zone: DeploymentZoneIntel | null): void;
  setOriginZones(zones: readonly OriginZoneIntel[]): void;
  dispose(): void;
}

const CONTOUR_COLOR = new THREE.Color('#1d2420');
const SCORCH_COLOR = new THREE.Color('#241f1c');
const DEPLOY_GOLD_COLOR = new THREE.Color('#d8b36a');

/**
 * Pure deterministic helper mapping active opposing Origin Zones into priority-ordered
 * terrain shader tint slots (`Fresh: 0.14`, `Aging: 0.05`, `Stale: 0.00`).
 */
export function buildOriginZoneShaderSlots(
  zones: readonly OriginZoneIntel[],
): OriginZoneShaderSlot[] {
  const sorted = sortOriginZonesByPriority(zones);
  const slots: OriginZoneShaderSlot[] = [];

  for (let i = 0; i < MAX_SHADER_ORIGIN_ZONES; i += 1) {
    const zone = sorted[i];
    if (!zone) {
      slots.push({
        active: false,
        centerX: 0,
        centerZ: 0,
        radiusMeters: 0,
        fillAlpha: 0,
        colorHex: ORIGIN_ZONE_COLORS.howitzer.hex,
      });
      continue;
    }
    const style = ORIGIN_ZONE_FRESHNESS_STYLE[zone.freshness];
    slots.push({
      active: style.fillAlpha > 0,
      centerX: zone.center.x,
      centerZ: zone.center.z,
      radiusMeters: zone.radiusMeters,
      fillAlpha: style.fillAlpha,
      colorHex: ORIGIN_ZONE_COLORS[zone.unitClass].hex,
    });
  }

  return slots;
}

/**
 * Pure CPU parity mirror of the terrain fragment shader's combined tactical tint alpha cap
 * (`<= 0.18`), verifying overlapping Deployment Zone + Origin Zones never wash out terrain relief.
 */
export function computeCombinedZoneTintAlpha(
  worldX: number,
  worldZ: number,
  deploymentZone: DeploymentZoneIntel | null,
  originZones: readonly OriginZoneIntel[],
): number {
  const half = BATTLEFIELD_CONFIG.playableMaxCoord;
  if (Math.abs(worldX) > half || Math.abs(worldZ) > half) return 0;

  let accumAlpha = 0;
  if (deploymentZone) {
    const d = Math.hypot(worldX - deploymentZone.center.x, worldZ - deploymentZone.center.z);
    if (d <= deploymentZone.radiusMeters) {
      accumAlpha += 0.08;
    }
  }
  const slots = buildOriginZoneShaderSlots(originZones);
  for (const slot of slots) {
    if (!slot.active) continue;
    const d = Math.hypot(worldX - slot.centerX, worldZ - slot.centerZ);
    if (d <= slot.radiusMeters) {
      accumAlpha += slot.fillAlpha;
    }
  }
  return Math.min(MAX_COMBINED_OVERLAY_ALPHA, accumAlpha);
}

/**
 * Builds the flat-shaded linear-sRGB `MeshStandardMaterial` with `onBeforeCompile` injecting:
 * 1. Hybrid tactical zone tints (Turn 1 Deployment Zone ~8% muted gold wash + opposing Origin Zones
 *    at Fresh 14% / Aging 5% / Stale 0%, prioritized MLRS over Howitzer & fresher over staler,
 *    strictly capped at <= 18% combined alpha and clipped inside playable bounds `[-120, +120]`).
 * 2. Post-tint crater scorch from per-vertex `aCraterScorch` so crater bowls remain crisp inside zones.
 * 3. Post-tint anti-aliased `fwidth(vWorldY)` minor (2 m) and major (10 m) topographic elevation contour lines.
 */
export function createStylizedTerrainMaterial(): TerrainMaterialHandle {
  const uniforms: TerrainShaderUniforms = {
    uContourMinorStep: { value: 2.0 },
    uContourMajorStep: { value: 10.0 },
    uContourMinorOpacity: { value: 0.17 },
    uContourMajorOpacity: { value: 0.34 },
    uContourColor: { value: CONTOUR_COLOR.clone() },
    uScorchColor: { value: SCORCH_COLOR.clone() },
    uPlayableHalf: { value: BATTLEFIELD_CONFIG.playableMaxCoord },
    uDeployActive: { value: 0.0 },
    uDeployCenter: { value: new THREE.Vector2(0, 0) },
    uDeployRadius: { value: 60.0 },
    uDeployColor: { value: DEPLOY_GOLD_COLOR.clone() },
    uDeployAlpha: { value: 0.08 },
    uOriginGeom: {
      value: Array.from({ length: MAX_SHADER_ORIGIN_ZONES }, () => new THREE.Vector4(0, 0, 0, 0)),
    },
    uOriginColor: {
      value: Array.from(
        { length: MAX_SHADER_ORIGIN_ZONES },
        () => new THREE.Color(ORIGIN_ZONE_COLORS.howitzer.hex),
      ),
    },
    uGrainStrength: { value: 0.11 },
    uGrainFineScale: { value: 0.85 },
    uGrainCoarseScale: { value: 0.16 },
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    flatShading: true,
    vertexColors: true,
    roughness: 0.91,
    metalness: 0.03,
  });

  material.customProgramCacheKey = () => 'cb-terrain-contours-scorch-grain-v2';

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uContourMinorStep = uniforms.uContourMinorStep;
    shader.uniforms.uContourMajorStep = uniforms.uContourMajorStep;
    shader.uniforms.uContourMinorOpacity = uniforms.uContourMinorOpacity;
    shader.uniforms.uContourMajorOpacity = uniforms.uContourMajorOpacity;
    shader.uniforms.uContourColor = uniforms.uContourColor;
    shader.uniforms.uScorchColor = uniforms.uScorchColor;
    shader.uniforms.uPlayableHalf = uniforms.uPlayableHalf;
    shader.uniforms.uDeployActive = uniforms.uDeployActive;
    shader.uniforms.uDeployCenter = uniforms.uDeployCenter;
    shader.uniforms.uDeployRadius = uniforms.uDeployRadius;
    shader.uniforms.uDeployColor = uniforms.uDeployColor;
    shader.uniforms.uDeployAlpha = uniforms.uDeployAlpha;
    shader.uniforms.uOriginGeom = uniforms.uOriginGeom;
    shader.uniforms.uOriginColor = uniforms.uOriginColor;
    shader.uniforms.uGrainStrength = uniforms.uGrainStrength;
    shader.uniforms.uGrainFineScale = uniforms.uGrainFineScale;
    shader.uniforms.uGrainCoarseScale = uniforms.uGrainCoarseScale;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aCraterScorch;
varying vec3 vTerrainWorldPos;
varying float vCraterScorch;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vec4 cbWorldPos = modelMatrix * vec4( transformed, 1.0 );
vTerrainWorldPos = cbWorldPos.xyz;
vCraterScorch = aCraterScorch;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uContourMinorStep;
uniform float uContourMajorStep;
uniform float uContourMinorOpacity;
uniform float uContourMajorOpacity;
uniform vec3 uContourColor;
uniform vec3 uScorchColor;
uniform float uPlayableHalf;
uniform float uDeployActive;
uniform vec2 uDeployCenter;
uniform float uDeployRadius;
uniform vec3 uDeployColor;
uniform float uDeployAlpha;
uniform vec4 uOriginGeom[${MAX_SHADER_ORIGIN_ZONES}];
uniform vec3 uOriginColor[${MAX_SHADER_ORIGIN_ZONES}];
uniform float uGrainStrength;
uniform float uGrainFineScale;
uniform float uGrainCoarseScale;
varying vec3 vTerrainWorldPos;
varying float vCraterScorch;

// World-space value noise for terrain grain (#62). Anchored to the ground, so it never swims.
float cbHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float cbValueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(cbHash(i), cbHash(i + vec2(1.0, 0.0)), f.x),
    mix(cbHash(i + vec2(0.0, 1.0)), cbHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}

float cbContourLine(float worldY, float stepMeters, float lineWidth) {
  float coord = worldY / stepMeters;
  float rawFw = fwidth(coord);
  float slopeFade = smoothstep(0.0004, 0.004, rawFw);
  float fw = max(rawFw, 1e-4);
  float dist = abs(fract(coord - 0.5) - 0.5) / fw;
  return (1.0 - smoothstep(0.0, lineWidth, dist)) * slopeFade;
}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
// 0. Light world-space grain under everything else, so tints and contour lines stay crisp.
//    The fine octave fades out once a pixel covers more than about one noise cell.
vec2 cbGrainXZ = vTerrainWorldPos.xz;
float cbFineFade = 1.0 - smoothstep(0.35, 1.1, length(fwidth(cbGrainXZ * uGrainFineScale)));
float cbGrain =
  (cbValueNoise(cbGrainXZ * uGrainFineScale) - 0.5) * 0.6 * cbFineFade +
  (cbValueNoise(cbGrainXZ * uGrainCoarseScale + 17.0) - 0.5) * 0.4;
diffuseColor.rgb *= 1.0 + cbGrain * uGrainStrength;

// 1. Hybrid tactical zone tints (Tier 5 Deployment Zone + Tier 4 Origin Zones, clipped to playable bounds & <= 18% combined alpha cap)
bool cbInPlayable = abs(vTerrainWorldPos.x) <= uPlayableHalf && abs(vTerrainWorldPos.z) <= uPlayableHalf;
if (cbInPlayable) {
  vec3 cbZoneRgb = vec3(0.0);
  float cbZoneAlpha = 0.0;

  // Tier 5: Turn 1 Deployment Zone wash (~8%)
  if (uDeployActive > 0.5) {
    float dzDist = length(vTerrainWorldPos.xz - uDeployCenter);
    float dzEdge = 1.0 - smoothstep(uDeployRadius - 1.2, uDeployRadius, dzDist);
    float dzA = dzEdge * uDeployAlpha;
    if (dzA > 0.001) {
      cbZoneRgb = uDeployColor;
      cbZoneAlpha = dzA;
    }
  }

  // Tier 4: Opposing Origin Zones (last slot lowest priority -> slot 0 highest: MLRS over Howitzer, fresher over staler)
  for (int i = ${MAX_SHADER_ORIGIN_ZONES - 1}; i >= 0; i--) {
    vec4 oz = uOriginGeom[i];
    if (oz.w > 0.001 && oz.z > 0.1) {
      float ozDist = length(vTerrainWorldPos.xz - oz.xy);
      float ozEdge = 1.0 - smoothstep(oz.z - 0.9, oz.z, ozDist);
      float ozA = ozEdge * oz.w;
      if (ozA > 0.001) {
        // Higher-priority Origin Zone dominates hue while total alpha remains strictly capped <= 0.18
        cbZoneRgb = mix(cbZoneRgb, uOriginColor[i], cbZoneAlpha > 0.001 ? 0.78 : 1.0);
        cbZoneAlpha = min(0.18, cbZoneAlpha + ozA);
      }
    }
  }

  if (cbZoneAlpha > 0.001) {
    diffuseColor.rgb = mix(diffuseColor.rgb, cbZoneRgb, min(0.18, cbZoneAlpha));
  }
}

// 2. Post-tint crater scorch (composited after overlay tint so craters stay crisp inside zones)
float cbScorch = clamp(vCraterScorch, 0.0, 1.0);
diffuseColor.rgb = mix(diffuseColor.rgb, uScorchColor, cbScorch * 0.88);

// 3. Post-tint anti-aliased fwidth topographic elevation contour lines
float cbMinor = cbContourLine(vTerrainWorldPos.y, uContourMinorStep, 1.05);
float cbMajor = cbContourLine(vTerrainWorldPos.y, uContourMajorStep, 1.45);
float cbContourAlpha = max(cbMinor * uContourMinorOpacity, cbMajor * uContourMajorOpacity);
diffuseColor.rgb = mix(diffuseColor.rgb, uContourColor, cbContourAlpha);`,
      );
  };

  return {
    material,
    uniforms,
    setDeploymentZone(zone: DeploymentZoneIntel | null): void {
      if (!zone) {
        uniforms.uDeployActive.value = 0.0;
        return;
      }
      uniforms.uDeployActive.value = 1.0;
      uniforms.uDeployCenter.value.set(zone.center.x, zone.center.z);
      uniforms.uDeployRadius.value = zone.radiusMeters;
    },
    setOriginZones(zones: readonly OriginZoneIntel[]): void {
      const slots = buildOriginZoneShaderSlots(zones);
      for (let i = 0; i < MAX_SHADER_ORIGIN_ZONES; i += 1) {
        const slot = slots[i]!;
        uniforms.uOriginGeom.value[i]!.set(
          slot.centerX,
          slot.centerZ,
          slot.radiusMeters,
          slot.fillAlpha,
        );
        uniforms.uOriginColor.value[i]!.set(slot.colorHex);
      }
    },
    dispose(): void {
      material.dispose();
    },
  };
}
