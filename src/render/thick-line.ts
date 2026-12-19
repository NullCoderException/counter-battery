import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { Vec3 } from '../contracts/sim';

/**
 * Screen-space thick polylines (issue #61) built on `Line2` / `LineMaterial`.
 *
 * `LineBasicMaterial` draws a 1px hairline on most backends. `Line2` draws each segment as an
 * instanced quad with a width in CSS pixels. `LineGeometry.setPositions` allocates a fresh
 * instanced buffer on every call, which would leak GL buffers on per-frame updates (see
 * `dynamic-geometry.ts`), so this helper owns one preallocated instanced buffer per line,
 * writes into it in place and only changes `instanceCount`.
 *
 * `LineMaterial.resolution` needs no manual upkeep: `LineSegments2.onBeforeRender` copies the
 * renderer's current viewport into it every frame, so it stays correct across resizes.
 */

export interface ThickLineOptions {
  readonly name: string;
  /** Initial capacity in points. The buffer grows (rarely, geometrically) if exceeded. */
  readonly maxPoints: number;
  /** Line width in CSS pixels. */
  readonly widthPx: number;
  readonly color?: THREE.ColorRepresentation;
  readonly opacity?: number;
  /** Per-point colours passed to `setPoints` instead of the single material colour. */
  readonly vertexColors?: boolean;
  readonly depthWrite?: boolean;
}

export interface ThickLineHandle {
  readonly line: Line2;
  readonly material: LineMaterial;
  /** Number of points currently drawn (0 when fewer than two were supplied). */
  pointCount(): number;
  /** Current capacity in points. */
  capacity(): number;
  /**
   * Draws a polyline through `pointCount` packed xyz points. `colors` (packed rgb per point) is
   * required when the line was created with `vertexColors`.
   */
  setPoints(coords: ArrayLike<number>, pointCount: number, colors?: ArrayLike<number>): void;
  dispose(): void;
}

const MIN_POINTS = 2;

export function createThickLine(options: ThickLineOptions): ThickLineHandle {
  const useVertexColors = options.vertexColors === true;
  const geometry = new LineGeometry();
  const material = new LineMaterial({
    color: options.color ?? 0xffffff,
    linewidth: options.widthPx,
    worldUnits: false,
    vertexColors: useVertexColors,
    transparent: true,
    opacity: options.opacity ?? 1,
    depthWrite: options.depthWrite ?? true,
  });

  let capacityPoints = 0;
  let segmentBuffer: THREE.InstancedInterleavedBuffer | null = null;
  let colorBuffer: THREE.InstancedInterleavedBuffer | null = null;
  let drawnPoints = 0;

  const allocate = (points: number): void => {
    if (segmentBuffer) {
      // Frees the GL buffers of the outgrown attributes before they are replaced.
      geometry.dispose();
    }
    capacityPoints = Math.max(MIN_POINTS, points);
    const segments = capacityPoints - 1;
    segmentBuffer = new THREE.InstancedInterleavedBuffer(new Float32Array(segments * 6), 6, 1);
    segmentBuffer.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('instanceStart', new THREE.InterleavedBufferAttribute(segmentBuffer, 3, 0));
    geometry.setAttribute('instanceEnd', new THREE.InterleavedBufferAttribute(segmentBuffer, 3, 3));
    if (useVertexColors) {
      colorBuffer = new THREE.InstancedInterleavedBuffer(new Float32Array(segments * 6), 6, 1);
      colorBuffer.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute(
        'instanceColorStart',
        new THREE.InterleavedBufferAttribute(colorBuffer, 3, 0),
      );
      geometry.setAttribute(
        'instanceColorEnd',
        new THREE.InterleavedBufferAttribute(colorBuffer, 3, 3),
      );
    }
  };

  allocate(options.maxPoints);
  geometry.instanceCount = 0;

  const line = new Line2(geometry, material);
  line.name = options.name;
  // Points change every frame; skip culling instead of recomputing bounds per update.
  line.frustumCulled = false;
  line.visible = false;

  const writeSegments = (
    target: Float32Array,
    source: ArrayLike<number>,
    pointCount: number,
  ): void => {
    for (let s = 0; s < pointCount - 1; s += 1) {
      const from = s * 3;
      const to = s * 6;
      target[to] = source[from]!;
      target[to + 1] = source[from + 1]!;
      target[to + 2] = source[from + 2]!;
      target[to + 3] = source[from + 3]!;
      target[to + 4] = source[from + 4]!;
      target[to + 5] = source[from + 5]!;
    }
  };

  return {
    line,
    material,

    pointCount(): number {
      return drawnPoints;
    },

    capacity(): number {
      return capacityPoints;
    },

    setPoints(coords: ArrayLike<number>, pointCount: number, colors?: ArrayLike<number>): void {
      if (pointCount < 2) {
        drawnPoints = 0;
        geometry.instanceCount = 0;
        return;
      }
      if (pointCount > capacityPoints) {
        allocate(Math.max(pointCount, capacityPoints * 2));
      }
      writeSegments(segmentBuffer!.array as Float32Array, coords, pointCount);
      segmentBuffer!.needsUpdate = true;
      if (colorBuffer && colors) {
        writeSegments(colorBuffer.array as Float32Array, colors, pointCount);
        colorBuffer.needsUpdate = true;
      }
      drawnPoints = pointCount;
      geometry.instanceCount = pointCount - 1;
    },

    dispose(): void {
      geometry.dispose();
      material.dispose();
    },
  };
}

export interface FadingTrailOptions {
  readonly name: string;
  /** Trail length cap in recorded points; older points are dropped. */
  readonly maxPoints: number;
  /**
   * Optional cap on the drawn length in metres, measured back from the head. Without it the
   * length depends on frame rate (few, widely spaced points on a slow frame).
   */
  readonly maxLengthMeters?: number;
  /** Minimum distance in metres between recorded points. */
  readonly minSpacingMeters: number;
  readonly widthPx: number;
  /** RGB in [0, 1] at the projectile (head) and at the oldest point (tail). */
  readonly headColor: readonly [number, number, number];
  readonly tailColor: readonly [number, number, number];
  /** Brightness multiplier at the tail (1 = no dimming toward the tail). */
  readonly tailIntensity: number;
  readonly baseOpacity: number;
  readonly fadeRatePerSec: number;
  readonly renderOrder: number;
}

export interface FadingTrailHandle {
  readonly object: Line2;
  /** Records the projectile's current position and restores full opacity. */
  push(position: Vec3): void;
  /** Fades the trail out once its projectile is gone. */
  fade(dtSec: number): void;
  reset(): void;
  pointCount(): number;
  dispose(): void;
}

/**
 * World-space trail behind a projectile, drawn as a thick line that brightens toward the head.
 * It only ever contains positions passed to `push`, so a terminal-masked incoming projectile
 * has no trail geometry before its first visible frame (ADR-0001).
 */
export function createFadingTrail(options: FadingTrailOptions): FadingTrailHandle {
  const thick = createThickLine({
    name: options.name,
    maxPoints: options.maxPoints,
    widthPx: options.widthPx,
    vertexColors: true,
    opacity: options.baseOpacity,
    depthWrite: false,
  });
  thick.line.renderOrder = options.renderOrder;

  // Ring of recorded points, re-packed oldest-first on each change. No per-frame allocation.
  const ring = new Float32Array(options.maxPoints * 3);
  const packed = new Float32Array(options.maxPoints * 3);
  const colors = new Float32Array(options.maxPoints * 3);
  let start = 0;
  let count = 0;
  let opacity = options.baseOpacity;
  let lastX = 0;
  let lastY = 0;
  let lastZ = 0;

  const sync = (): void => {
    if (count < 2) {
      thick.setPoints(packed, 0);
      thick.line.visible = false;
      return;
    }
    // Trim from the tail so the drawn length never exceeds the cap, shortening the oldest
    // remaining segment to land exactly on it.
    if (options.maxLengthMeters !== undefined) {
      let remaining = options.maxLengthMeters;
      for (let i = count - 1; i > 0; i -= 1) {
        const a = ((start + i) % options.maxPoints) * 3;
        const b = ((start + i - 1) % options.maxPoints) * 3;
        const seg = Math.hypot(ring[a]! - ring[b]!, ring[a + 1]! - ring[b + 1]!, ring[a + 2]! - ring[b + 2]!);
        if (seg >= remaining) {
          const k = seg > 0 ? remaining / seg : 0;
          ring[b] = ring[a]! + (ring[b]! - ring[a]!) * k;
          ring[b + 1] = ring[a + 1]! + (ring[b + 1]! - ring[a + 1]!) * k;
          ring[b + 2] = ring[a + 2]! + (ring[b + 2]! - ring[a + 2]!) * k;
          start = (start + i - 1) % options.maxPoints;
          count -= i - 1;
          break;
        }
        remaining -= seg;
      }
    }
    for (let i = 0; i < count; i += 1) {
      const src = ((start + i) % options.maxPoints) * 3;
      const dst = i * 3;
      packed[dst] = ring[src]!;
      packed[dst + 1] = ring[src + 1]!;
      packed[dst + 2] = ring[src + 2]!;
      const t = i / (count - 1);
      const intensity = options.tailIntensity + (1 - options.tailIntensity) * t;
      colors[dst] = (options.tailColor[0] + (options.headColor[0] - options.tailColor[0]) * t) * intensity;
      colors[dst + 1] = (options.tailColor[1] + (options.headColor[1] - options.tailColor[1]) * t) * intensity;
      colors[dst + 2] = (options.tailColor[2] + (options.headColor[2] - options.tailColor[2]) * t) * intensity;
    }
    thick.setPoints(packed, count, colors);
    thick.line.visible = opacity > 0.02;
  };

  return {
    object: thick.line,

    push(position: Vec3): void {
      opacity = options.baseOpacity;
      thick.material.opacity = opacity;
      if (
        count > 0 &&
        Math.hypot(position.x - lastX, position.y - lastY, position.z - lastZ) <
          options.minSpacingMeters
      ) {
        return;
      }
      let slot: number;
      if (count < options.maxPoints) {
        slot = (start + count) % options.maxPoints;
        count += 1;
      } else {
        slot = start;
        start = (start + 1) % options.maxPoints;
      }
      ring[slot * 3] = position.x;
      ring[slot * 3 + 1] = position.y;
      ring[slot * 3 + 2] = position.z;
      lastX = position.x;
      lastY = position.y;
      lastZ = position.z;
      sync();
    },

    fade(dtSec: number): void {
      if (!thick.line.visible) return;
      opacity = Math.max(0, opacity - dtSec * options.fadeRatePerSec);
      thick.material.opacity = opacity;
      if (opacity <= 0.02) {
        thick.line.visible = false;
      }
    },

    reset(): void {
      start = 0;
      count = 0;
      opacity = options.baseOpacity;
      thick.material.opacity = opacity;
      thick.setPoints(packed, 0);
      thick.line.visible = false;
    },

    pointCount(): number {
      return count;
    },

    dispose(): void {
      thick.dispose();
    },
  };
}
