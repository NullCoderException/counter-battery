import * as THREE from 'three';
import { BATTLEFIELD_CONFIG, type DeploymentZoneIntel } from '../contracts/sim';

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
}

export interface TerrainMaterialHandle {
  readonly material: THREE.MeshStandardMaterial;
  readonly uniforms: TerrainShaderUniforms;
  setDeploymentZone(zone: DeploymentZoneIntel | null): void;
  dispose(): void;
}

const CONTOUR_COLOR = new THREE.Color('#1d2420');
const SCORCH_COLOR = new THREE.Color('#241f1c');
const DEPLOY_GOLD_COLOR = new THREE.Color('#d8b36a');

/**
 * Builds the flat-shaded linear-sRGB `MeshStandardMaterial` with `onBeforeCompile` injecting:
 * 1. Soft tactical zone tint (Turn 1 Deployment Zone ~8% muted gold wash, clamped <= 18% total alpha,
 *    clipped cleanly inside playable bounds `[-120, +120]`).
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
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    flatShading: true,
    vertexColors: true,
    roughness: 0.91,
    metalness: 0.03,
  });

  material.customProgramCacheKey = () => 'cb-terrain-contours-scorch-v1';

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
varying vec3 vTerrainWorldPos;
varying float vCraterScorch;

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
// 1. Tactical zone tint (soft muted-gold Deployment Zone wash, clipped to playable bounds & <= 18% cap)
bool cbInPlayable = abs(vTerrainWorldPos.x) <= uPlayableHalf && abs(vTerrainWorldPos.z) <= uPlayableHalf;
if (uDeployActive > 0.5 && cbInPlayable) {
  float dzDist = length(vTerrainWorldPos.xz - uDeployCenter);
  float dzEdge = 1.0 - smoothstep(uDeployRadius - 1.2, uDeployRadius, dzDist);
  float overlayAlpha = min(0.18, dzEdge * uDeployAlpha);
  diffuseColor.rgb = mix(diffuseColor.rgb, uDeployColor, overlayAlpha);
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
    dispose(): void {
      material.dispose();
    },
  };
}
