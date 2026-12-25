import { BATTLEFIELD_CONFIG, type BattlefieldArchetype } from '../contracts/sim';
import { createPrng, type Prng } from './prng';
import { CELL_SIZE, GRID_CELLS, GRID_VERTICES, HALF_WORLD } from './terrain';

export const BATTLEFIELD_ARCHETYPES: readonly BattlefieldArchetype[] = [
  'central_ridge_passes',
  'twin_ridges_valley',
  'rolling_highlands',
] as const;

const MIN_ELEV = BATTLEFIELD_CONFIG.minElevationMeters;
const MAX_ELEV = BATTLEFIELD_CONFIG.maxElevationMeters;

export function pickBattlefieldArchetype(prng: Prng): BattlefieldArchetype {
  const idx = prng.nextUint32() % BATTLEFIELD_ARCHETYPES.length;
  return BATTLEFIELD_ARCHETYPES[idx]!;
}

/** Deterministic child seed derived from `(seed, salt)` via SplitMix-style avalanche. */
export function deriveSubSeed(seed: number, salt: number): number {
  let x = (seed ^ Math.imul((salt + 1) >>> 0, 0x9e3779b9)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x21f0aaad) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97) >>> 0;
  return (x ^ (x >>> 15)) >>> 0;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function gaussian(dist: number, sigma: number): number {
  const r = dist / sigma;
  return Math.exp(-0.5 * r * r);
}

/** Reads a noise layer at grid vertex `(ix, iz)`. */
type GridNoise = (ix: number, iz: number) => number;

/** Lattice cell and blend weight of every grid line along one axis of a noise layer. */
interface NoiseAxis {
  readonly cell: Uint8Array;
  readonly nextCell: Uint8Array;
  readonly weight: Float64Array;
}

function createNoiseAxis(toLattice: (world: number) => number): NoiseAxis {
  const cell = new Uint8Array(GRID_VERTICES);
  const nextCell = new Uint8Array(GRID_VERTICES);
  const weight = new Float64Array(GRID_VERTICES);
  for (let i = 0; i < GRID_VERTICES; i += 1) {
    const lattice = toLattice(-HALF_WORLD + i * CELL_SIZE);
    const base = Math.floor(lattice);
    cell[i] = base & 255;
    nextCell[i] = (base + 1) & 255;
    weight[i] = fade(lattice - base);
  }
  return { cell, nextCell, weight };
}

interface ValueNoise2D {
  /**
   * The noise over the vertex grid, with `toX` and `toZ` mapping world metres to lattice units.
   * The work that depends on one axis only is done once per grid line, not once per vertex.
   */
  overGrid(toX: (x: number) => number, toZ: (z: number) => number): GridNoise;
}

/** Seeded 2D gradient-free lattice value noise with quintic C² interpolation. */
function createValueNoise2D(prng: Prng): ValueNoise2D {
  const perm = new Uint8Array(512);
  const values = new Float32Array(256);
  const base = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    base[i] = i;
    values[i] = prng.next();
  }
  for (let i = 255; i > 0; i -= 1) {
    const j = prng.nextUint32() % (i + 1);
    const tmp = base[i]!;
    base[i] = base[j]!;
    base[j] = tmp;
  }
  for (let i = 0; i < 512; i += 1) {
    perm[i] = base[i & 255]!;
  }

  return {
    overGrid(toX, toZ) {
      const xAxis = createNoiseAxis(toX);
      const zAxis = createNoiseAxis(toZ);
      return (ix, iz) => {
        const px0 = perm[xAxis.cell[ix]!]!;
        const px1 = perm[xAxis.nextCell[ix]!]!;
        const z0 = zAxis.cell[iz]!;
        const z1 = zAxis.nextCell[iz]!;
        const u = xAxis.weight[ix]!;

        const h00 = values[perm[(px0 + z0) & 255]!]!;
        const h10 = values[perm[(px1 + z0) & 255]!]!;
        const h01 = values[perm[(px0 + z1) & 255]!]!;
        const h11 = values[perm[(px1 + z1) & 255]!]!;

        return lerp(lerp(h00, h10, u), lerp(h01, h11, u), zAxis.weight[iz]!);
      };
    },
  };
}

function createFbm(noise: ValueNoise2D, ox: number, oz: number): GridNoise {
  const n0 = noise.overGrid((x) => x * (1 / 78) + ox, (z) => z * (1 / 78) + oz);
  const n1 = noise.overGrid((x) => x * (1 / 40) + ox + 17.3, (z) => z * (1 / 40) + oz + 31.7);
  const n2 = noise.overGrid((x) => x * (1 / 20) + ox + 34.6, (z) => z * (1 / 20) + oz + 63.4);
  return (ix, iz) =>
    (n0(ix, iz) * 2 - 1) * 0.56 + (n1(ix, iz) * 2 - 1) * 0.28 + (n2(ix, iz) * 2 - 1) * 0.16;
}

function createRidged(noise: ValueNoise2D, ox: number, oz: number): GridNoise {
  const n0 = noise.overGrid((x) => x * (1 / 52) + ox, (z) => z * (1 / 52) + oz);
  const n1 = noise.overGrid((x) => x * (1 / 26) + ox + 23.1, (z) => z * (1 / 26) + oz + 11.9);
  return (ix, iz) => {
    const r0 = 1 - Math.abs(n0(ix, iz) * 2 - 1);
    const r1 = 1 - Math.abs(n1(ix, iz) * 2 - 1);
    return r0 * r0 * 0.68 + r1 * r1 * 0.32;
  };
}

interface CentralRidgeParams {
  readonly ridgeOffsetZ: number;
  readonly ridgeSkew: number;
  readonly curveAmp1: number;
  readonly curvePhase1: number;
  readonly curveAmp2: number;
  readonly curvePhase2: number;
  readonly ridgeWidth: number;
  readonly ridgePeak: number;
  readonly passes: readonly { readonly x: number; readonly width: number; readonly depth: number }[];
  readonly basinBase: number;
  readonly flankTilt: number;
}

interface TwinRidgesParams {
  readonly valleyCenterX: number;
  readonly valleySkew: number;
  readonly valleyCurveAmp: number;
  readonly valleyCurvePhase: number;
  readonly westRidgeX: number;
  readonly eastRidgeX: number;
  readonly ridgeWidth: number;
  readonly westPeak: number;
  readonly eastPeak: number;
  readonly spurs: readonly {
    readonly x: number;
    readonly z: number;
    readonly sx: number;
    readonly sz: number;
    readonly height: number;
  }[];
  readonly valleyFloor: number;
}

interface RollingHighlandsParams {
  readonly hills: readonly {
    readonly cx: number;
    readonly cz: number;
    readonly cosAngle: number;
    readonly sinAngle: number;
    readonly sx: number;
    readonly sz: number;
    readonly height: number;
  }[];
  readonly baseHeight: number;
  readonly gentleSlopeX: number;
}

function makeCentralRidgeParams(prng: Prng): CentralRidgeParams {
  const passCount = prng.next() < 0.45 ? 1 : 2;
  const passes: { x: number; width: number; depth: number }[] = [];
  if (passCount === 1) {
    passes.push({
      x: (prng.next() * 2 - 1) * 48,
      width: 24 + prng.next() * 12,
      depth: 15 + prng.next() * 7,
    });
  } else {
    passes.push({
      x: -55 + prng.next() * 32,
      width: 22 + prng.next() * 10,
      depth: 14 + prng.next() * 7,
    });
    passes.push({
      x: 23 + prng.next() * 32,
      width: 22 + prng.next() * 10,
      depth: 14 + prng.next() * 7,
    });
  }

  return {
    ridgeOffsetZ: (prng.next() * 2 - 1) * 8,
    ridgeSkew: (prng.next() * 2 - 1) * 0.14,
    curveAmp1: 8 + prng.next() * 10,
    curvePhase1: prng.next() * Math.PI * 2,
    curveAmp2: 4 + prng.next() * 5,
    curvePhase2: prng.next() * Math.PI * 2,
    ridgeWidth: 28 + prng.next() * 8,
    ridgePeak: 24 + prng.next() * 8,
    passes,
    basinBase: 7.5 + prng.next() * 3.5,
    flankTilt: (prng.next() * 2 - 1) * 2.5,
  };
}

function evalCentralRidge(x: number, z: number, p: CentralRidgeParams): { h: number; ridgeMask: number } {
  const zCurve =
    p.ridgeOffsetZ +
    p.ridgeSkew * x +
    p.curveAmp1 * Math.sin(x / 52 + p.curvePhase1) +
    p.curveAmp2 * Math.cos(x / 27 + p.curvePhase2);
  const distToRidge = Math.abs(z - zCurve);
  let ridge = gaussian(distToRidge, p.ridgeWidth) * p.ridgePeak;

  for (const pass of p.passes) {
    const passMask = gaussian(x - pass.x, pass.width) * gaussian(distToRidge, p.ridgeWidth * 1.15);
    ridge = Math.max(0, ridge - pass.depth * passMask);
  }

  // Gentle rolling shelves toward the outer edges without steep back cliffs
  const edgeRise = Math.pow(Math.min(1, Math.abs(x) / 135), 2) * 4.5;
  const h = p.basinBase + ridge + edgeRise + (x / HALF_WORLD) * p.flankTilt;
  const ridgeMask = Math.min(1, ridge / Math.max(1, p.ridgePeak));
  return { h, ridgeMask };
}

function makeTwinRidgesParams(prng: Prng): TwinRidgesParams {
  const spurCount = 3;
  const spurs: { x: number; z: number; sx: number; sz: number; height: number }[] = [];
  for (let i = 0; i < spurCount; i += 1) {
    const side = i % 2 === 0 ? -1 : 1;
    spurs.push({
      x: side * (22 + prng.next() * 28),
      z: -48 + i * 48 + (prng.next() * 2 - 1) * 14,
      sx: 24 + prng.next() * 14,
      sz: 20 + prng.next() * 12,
      height: 7 + prng.next() * 8,
    });
  }
  return {
    valleyCenterX: (prng.next() * 2 - 1) * 10,
    valleySkew: (prng.next() * 2 - 1) * 0.12,
    valleyCurveAmp: 9 + prng.next() * 8,
    valleyCurvePhase: prng.next() * Math.PI * 2,
    westRidgeX: -76 - prng.next() * 16,
    eastRidgeX: 76 + prng.next() * 16,
    ridgeWidth: 32 + prng.next() * 10,
    westPeak: 22 + prng.next() * 9,
    eastPeak: 22 + prng.next() * 9,
    spurs,
    valleyFloor: 4.5 + prng.next() * 3.0,
  };
}

function evalTwinRidges(x: number, z: number, p: TwinRidgesParams): { h: number; ridgeMask: number } {
  const xShift =
    p.valleyCenterX + p.valleySkew * z + p.valleyCurveAmp * Math.sin(z / 54 + p.valleyCurvePhase);
  const lx = x - xShift;
  const west = gaussian(lx - p.westRidgeX, p.ridgeWidth) * p.westPeak;
  const east = gaussian(lx - p.eastRidgeX, p.ridgeWidth) * p.eastPeak;

  let spurH = 0;
  for (const s of p.spurs) {
    const dx = (x - s.x) / s.sx;
    const dz = (z - s.z) / s.sz;
    spurH += s.height * Math.exp(-0.5 * (dx * dx + dz * dz));
  }

  const h = p.valleyFloor + west + east + spurH;
  const ridgeMask = Math.min(1, (west + east) / Math.max(1, Math.max(p.westPeak, p.eastPeak)));
  return { h, ridgeMask };
}

function makeRollingHighlandsParams(prng: Prng): RollingHighlandsParams {
  // 3 offset diagonal/broken ridge hills across the central and flank zones
  const anchors = [
    { xMin: -72, xMax: -18, zMin: -28, zMax: 24 },
    { xMin: 18, xMax: 72, zMin: -24, zMax: 28 },
    { xMin: -32, xMax: 32, zMin: -18, zMax: 18 },
  ] as const;
  const hills = anchors.map((a, idx) => ({
    cx: a.xMin + prng.next() * (a.xMax - a.xMin),
    cz: a.zMin + prng.next() * (a.zMax - a.zMin),
    angle: (prng.next() * 2 - 1) * 0.9 + (idx === 0 ? 0.45 : idx === 1 ? -0.45 : 0.15),
    sx: 36 + prng.next() * 16,
    sz: 24 + prng.next() * 10,
    height: (idx === 2 ? 14 : 18) + prng.next() * 10,
  }));

  // Plus 2 gentle outer flank knolls to frame the highland tableland
  hills.push({
    cx: -78 + prng.next() * 26,
    cz: -65 + prng.next() * 20,
    angle: prng.next() * Math.PI,
    sx: 34 + prng.next() * 12,
    sz: 28 + prng.next() * 12,
    height: 7 + prng.next() * 6,
  });
  hills.push({
    cx: 52 + prng.next() * 26,
    cz: 45 + prng.next() * 20,
    angle: prng.next() * Math.PI,
    sx: 34 + prng.next() * 12,
    sz: 28 + prng.next() * 12,
    height: 7 + prng.next() * 6,
  });

  return {
    hills: hills.map(({ angle, ...hill }) => ({
      ...hill,
      cosAngle: Math.cos(angle),
      sinAngle: Math.sin(angle),
    })),
    baseHeight: 7.0 + prng.next() * 3.0,
    gentleSlopeX: (prng.next() * 2 - 1) * 2.2,
  };
}

function evalRollingHighlands(
  x: number,
  z: number,
  p: RollingHighlandsParams,
): { h: number; ridgeMask: number } {
  let hillSum = 0;
  let maxHill = 0;
  for (const hill of p.hills) {
    const dx = x - hill.cx;
    const dz = z - hill.cz;
    const ca = hill.cosAngle;
    const sa = hill.sinAngle;
    const rx = (dx * ca + dz * sa) / hill.sx;
    const rz = (-dx * sa + dz * ca) / hill.sz;
    const contrib = hill.height * Math.exp(-0.5 * (rx * rx + rz * rz));
    hillSum += contrib;
    if (contrib > maxHill) maxHill = contrib;
  }
  const h = p.baseHeight + hillSum + (x / HALF_WORLD) * p.gentleSlopeX;
  const ridgeMask = Math.min(1, maxHill / 22);
  return { h, ridgeMask };
}

/**
 * Smooths isolated micro-spikes and relaxes extreme gradients so deliberate ridge scarps
 * remain visually legible (> 32°) without exceeding the 15% playable steep-cell budget.
 */
function relaxExtremeSlopes(heights: Float32Array, passes: number, maxDeltaPerEdge: number): void {
  const scratch = new Float32Array(heights.length);

  for (let pass = 0; pass < passes; pass += 1) {
    scratch.set(heights);
    for (let iz = 1; iz < GRID_VERTICES - 1; iz += 1) {
      const row = iz * GRID_VERTICES;
      for (let ix = 1; ix < GRID_VERTICES - 1; ix += 1) {
        const idx = row + ix;
        const h = heights[idx]!;
        const nL = heights[idx - 1]!;
        const nR = heights[idx + 1]!;
        const nU = heights[idx - GRID_VERTICES]!;
        const nD = heights[idx + GRID_VERTICES]!;

        const maxDiff = Math.max(
          Math.abs(h - nL),
          Math.abs(h - nR),
          Math.abs(h - nU),
          Math.abs(h - nD),
        );

        const avg = 0.25 * (nL + nR + nU + nD);
        // Smooth isolated single-vertex micro-spikes gently, and relax gradients over maxDeltaPerEdge
        if (maxDiff > maxDeltaPerEdge) {
          const excess = Math.min(1, (maxDiff - maxDeltaPerEdge) / 0.8 + 0.35);
          scratch[idx] = h + (avg - h) * (0.45 * excess);
        } else if (Math.abs(h - avg) > 0.35) {
          scratch[idx] = h + (avg - h) * 0.25;
        }
      }
    }
    heights.set(scratch);
  }
}

/**
 * Computes squared max triangle slope gradient (`tan²(slope)`) for every cell `(ix, iz)`
 * in the `128x128` grid matching Three.js `PlaneGeometry` `u + v <= 1` triangulation.
 * Avoids `Math.atan`/`Math.hypot` across 16,384 cells for fast spawn validation.
 */
export function computeCellSlopeTanSq(heights: Float32Array): Float32Array {
  const tanSq = new Float32Array(GRID_CELLS * GRID_CELLS);
  const invCellSq = 1 / (CELL_SIZE * CELL_SIZE);
  for (let iz = 0; iz < GRID_CELLS; iz += 1) {
    const r0 = iz * GRID_VERTICES;
    const r1 = (iz + 1) * GRID_VERTICES;
    const cellRow = iz * GRID_CELLS;
    for (let ix = 0; ix < GRID_CELLS; ix += 1) {
      const ha = heights[r0 + ix]!;
      const hd = heights[r0 + ix + 1]!;
      const hb = heights[r1 + ix]!;
      const hc = heights[r1 + ix + 1]!;
      const dx1 = hd - ha;
      const dz1 = hb - ha;
      const g1Sq = (dx1 * dx1 + dz1 * dz1) * invCellSq;
      const dx2 = hc - hb;
      const dz2 = hc - hd;
      const g2Sq = (dx2 * dx2 + dz2 * dz2) * invCellSq;
      tanSq[cellRow + ix] = g1Sq > g2Sq ? g1Sq : g2Sq;
    }
  }
  return tanSq;
}

/**
 * Generates a deterministic `129x129` Float32Array heightmap in `[0, 40] m`
 * using the 3-stage `sfc32` pipeline (warped macro archetype -> fBm + ridged detail ->
 * normalization + slope relaxation + natural 8m border continuation).
 */
export function generateHeightmap(
  seed: number,
  archetype: BattlefieldArchetype,
  rerollIndex: number,
): Float32Array {
  const prng = createPrng(deriveSubSeed(seed, rerollIndex * 31 + 7));
  const warpNoiseX = createValueNoise2D(prng);
  const warpNoiseZ = createValueNoise2D(prng);
  const fbmNoise = createValueNoise2D(prng);
  const ridgeNoise = createValueNoise2D(prng);

  const ox = prng.next() * 200;
  const oz = prng.next() * 200;
  const rx = prng.next() * 200;
  const rz = prng.next() * 200;
  const warpAmp = 10 + prng.next() * 7;

  const centralParams = archetype === 'central_ridge_passes' ? makeCentralRidgeParams(prng) : null;
  const twinParams = archetype === 'twin_ridges_valley' ? makeTwinRidgesParams(prng) : null;
  const highlandParams =
    archetype === 'rolling_highlands' ? makeRollingHighlandsParams(prng) : null;

  const targetPeak = 32 + prng.next() * 7; // [32, 39] m inside [0, 40] m
  const targetFloor = 0.5 + prng.next() * 2.0;

  const warpX = warpNoiseX.overGrid((x) => x / 88 + ox, (z) => z / 88 + oz);
  const warpZ = warpNoiseZ.overGrid((x) => x / 88 + rx, (z) => z / 88 + rz);
  const fbmDetail = createFbm(fbmNoise, ox, oz);
  const ridgedDetail = createRidged(ridgeNoise, rx, rz);

  const heights = new Float32Array(GRID_VERTICES * GRID_VERTICES);
  let rawMin = Number.POSITIVE_INFINITY;
  let rawMax = Number.NEGATIVE_INFINITY;

  for (let iz = 0; iz < GRID_VERTICES; iz += 1) {
    const wz = -HALF_WORLD + iz * CELL_SIZE;
    const row = iz * GRID_VERTICES;
    for (let ix = 0; ix < GRID_VERTICES; ix += 1) {
      const wx = -HALF_WORLD + ix * CELL_SIZE;

      // Stage 1: Organic domain-warped analytical macro profile
      const dx = (warpX(ix, iz) * 2 - 1) * warpAmp;
      const dz = (warpZ(ix, iz) * 2 - 1) * warpAmp;
      const sx = wx + dx;
      const sz = wz + dz;

      let macro: { h: number; ridgeMask: number };
      if (centralParams) {
        macro = evalCentralRidge(sx, sz, centralParams);
      } else if (twinParams) {
        macro = evalTwinRidges(sx, sz, twinParams);
      } else {
        macro = evalRollingHighlands(sx, sz, highlandParams!);
      }

      // Stage 2: Medium-wavelength 4-octave fBm + mild ridged detail on ridge zones
      const fbm = fbmDetail(ix, iz) * 4.2;
      const ridgeDetail = (ridgedDetail(ix, iz) - 0.35) * 5.2 * macro.ridgeMask;

      const h = macro.h + fbm + ridgeDetail;
      heights[row + ix] = h;
      if (h < rawMin) rawMin = h;
      if (h > rawMax) rawMax = h;
    }
  }

  // Stage 3: Normalize cleanly into [targetFloor, targetPeak] within [0, 40] m
  const span = Math.max(1e-3, rawMax - rawMin);
  const scale = (targetPeak - targetFloor) / span;
  for (let i = 0; i < heights.length; i += 1) {
    const normalized = targetFloor + (heights[i]! - rawMin) * scale;
    heights[i] = Math.max(MIN_ELEV, Math.min(MAX_ELEV, normalized));
  }

  // Slope relaxation: preserve deliberate ridge scarps while capping isolated spikes
  // tan(32°) * 2m ≈ 1.25 m; relaxing edges above ~1.18 m keeps scarps natural and <= 15% playable
  relaxExtremeSlopes(heights, 3, 1.18);

  // Final strict clamp to [0, 40] m
  for (let i = 0; i < heights.length; i += 1) {
    heights[i] = Math.max(MIN_ELEV, Math.min(MAX_ELEV, heights[i]!));
  }

  return heights;
}
