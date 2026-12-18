import * as THREE from 'three';

/**
 * Leak-free writes into per-frame overlay geometry.
 *
 * three.js only frees an attribute's GL buffer when its owning geometry is
 * disposed, so replacing an attribute with `geometry.setAttribute(name, new …)`
 * on every update leaks the old GL buffer for the life of the page. These helpers
 * keep one preallocated `DynamicDrawUsage` attribute per name, copy new data into
 * it, upload only the used range, and restrict drawing with `setDrawRange`.
 *
 * When the data outgrows the attribute's capacity, the geometry is disposed first
 * (which frees every GL buffer it owns; three.js re-uploads lazily on the next
 * render) and a larger attribute replaces the old one. Capacity grows
 * geometrically, so growth events are rare and bounded.
 */

const MIN_CAPACITY_ITEMS = 16;

function ensureCapacity(
  geometry: THREE.BufferGeometry,
  name: string,
  itemSize: number,
  neededFloats: number,
): THREE.BufferAttribute {
  const existing = geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
  if (existing && existing.itemSize === itemSize && existing.array.length >= neededFloats) {
    return existing;
  }

  const previousFloats = existing ? existing.array.length : 0;
  const capacityFloats = Math.max(
    neededFloats,
    previousFloats * 2,
    MIN_CAPACITY_ITEMS * itemSize,
  );
  const roundedFloats = Math.ceil(capacityFloats / itemSize) * itemSize;

  if (existing) {
    // Free the GL buffers of the outgrown attribute (and its siblings, which
    // re-upload on next use) before the old attribute object is dropped.
    geometry.dispose();
  }

  const attr = new THREE.BufferAttribute(new Float32Array(roundedFloats), itemSize);
  attr.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute(name, attr);
  return attr;
}

/**
 * Copies `data` into the geometry's reusable `name` attribute and flags the used
 * range for upload. Returns the number of items written.
 */
export function writeDynamicAttribute(
  geometry: THREE.BufferGeometry,
  name: string,
  data: ArrayLike<number>,
  itemSize: number,
): number {
  const attr = ensureCapacity(geometry, name, itemSize, data.length);
  const target = attr.array as Float32Array;
  target.set(data);
  attr.clearUpdateRanges();
  if (data.length > 0) {
    attr.addUpdateRange(0, data.length);
  }
  attr.needsUpdate = true;
  return Math.floor(data.length / itemSize);
}

/**
 * Writes `xyz` triples into the geometry's reusable `position` attribute, limits
 * the draw range to the written vertices, and refreshes bounds from the used
 * range only (stale tail data beyond the draw range is ignored).
 */
export function writeDynamicPositions(geometry: THREE.BufferGeometry, positions: ArrayLike<number>): void {
  const count = writeDynamicAttribute(geometry, 'position', positions, 3);
  geometry.setDrawRange(0, count);

  const box = geometry.boundingBox ?? new THREE.Box3();
  box.makeEmpty();
  const scratch = new THREE.Vector3();
  for (let i = 0; i < count; i += 1) {
    scratch.set(positions[i * 3]!, positions[i * 3 + 1]!, positions[i * 3 + 2]!);
    box.expandByPoint(scratch);
  }
  geometry.boundingBox = box;

  const sphere = geometry.boundingSphere ?? new THREE.Sphere();
  if (box.isEmpty()) {
    sphere.makeEmpty();
  } else {
    box.getBoundingSphere(sphere);
  }
  geometry.boundingSphere = sphere;
}

/**
 * Leak-free replacement for `Line.computeLineDistances()` (which allocates a new
 * `lineDistance` attribute on every call) for continuous line strips written via
 * {@link writeDynamicPositions}.
 */
export function writeDynamicLineDistances(geometry: THREE.BufferGeometry, positions: ArrayLike<number>): void {
  const count = Math.floor(positions.length / 3);
  const distances = new Float32Array(count);
  let total = 0;
  for (let i = 1; i < count; i += 1) {
    const dx = positions[i * 3]! - positions[(i - 1) * 3]!;
    const dy = positions[i * 3 + 1]! - positions[(i - 1) * 3 + 1]!;
    const dz = positions[i * 3 + 2]! - positions[(i - 1) * 3 + 2]!;
    total += Math.hypot(dx, dy, dz);
    distances[i] = total;
  }
  writeDynamicAttribute(geometry, 'lineDistance', distances, 1);
}
