import * as THREE from 'three';
import type { Line2 } from 'three/addons/lines/Line2.js';
import type { OrdnanceChoice } from '../contracts/client';
import { CHAFF_CONFIG, type AimPreviewResult, type TerrainView, type Vec3 } from '../contracts/sim';
import { writeDynamicLineDistances, writeDynamicPositions } from './dynamic-geometry';
import { OVERLAY_RENDER_ORDER } from './origin-zone-overlay';
import { createThickLine } from './thick-line';
import { sampleRenderTerrainHeight } from './unit-mesh';

export interface TrajectoryOverlayInput {
  readonly preview: AimPreviewResult | null;
  readonly showPreview: boolean;
  readonly showGhostArc: boolean;
  readonly ghostArcPoints: readonly Vec3[] | null;
  /** When given, the MLRS Salvo dispersion ring and Chaff preview ring are draped on this terrain (#56). */
  readonly terrain?: TerrainView | null;
  /** Active ordnance choice (`'he'` or `'chaff'`). Defaults to `'he'`. */
  readonly ordnance?: OrdnanceChoice;
}

/** Height above terrain for the draped Salvo dispersion rims. */
const SALVO_DRAPE_LIFT = 0.35;

/** Unit-circle geometry whose vertex heights can be re-draped in place (no new attributes). */
interface DrapeableGeometry {
  readonly geometry: THREE.BufferGeometry;
  readonly baseXZ: Float32Array;
}

function makeDrapeable(geometry: THREE.BufferGeometry): DrapeableGeometry {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  pos.setUsage(THREE.DynamicDrawUsage);
  const baseXZ = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i += 1) {
    baseXZ[i * 2] = pos.getX(i);
    baseXZ[i * 2 + 1] = pos.getZ(i);
  }
  return { geometry, baseXZ };
}

/**
 * Writes local Y so each vertex of a unit-circle geometry (scaled by `radius` in X/Z and
 * placed at `origin`) sits `lift` above the terrain under it. Flat local Y when no terrain.
 */
function drapeUnitCircle(
  drape: DrapeableGeometry,
  origin: Vec3,
  radius: number,
  terrain: TerrainView | null,
  lift: number,
): void {
  const pos = drape.geometry.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i += 1) {
    if (!terrain) {
      pos.setY(i, 0);
      continue;
    }
    const wx = origin.x + drape.baseXZ[i * 2]! * radius;
    const wz = origin.z + drape.baseXZ[i * 2 + 1]! * radius;
    pos.setY(i, sampleRenderTerrainHeight(terrain, wx, wz) + lift - origin.y);
  }
  pos.needsUpdate = true;
  drape.geometry.computeBoundingSphere();
}

export interface TrajectoryOverlayHandle {
  readonly group: THREE.Group;
  /** Thick screen-space aim arc (`Line2`, #61). */
  readonly arcLine: Line2;
  readonly reticleGroup: THREE.Group;
  readonly salvoRingGroup: THREE.Group;
  /** Draped 38 m Chaff Cloud coverage preview ring when aiming a Chaff round. */
  readonly chaffRingGroup: THREE.Group;
  readonly clipMarker: THREE.Group;
  readonly ghostLine: THREE.Line<THREE.BufferGeometry, THREE.LineDashedMaterial>;
  update(input: TrajectoryOverlayInput): void;
  dispose(): void;
}

const SAFE_ARC_COLOR = '#fde68a';
const SAFE_RETICLE_COLOR = '#fef3c7';
const CHAFF_ARC_COLOR = '#67e8f9';
const CHAFF_RETICLE_COLOR = '#cffafe';
const RISK_COLOR = '#f87171';
const GHOST_COLOR = '#cbd5e1';
/** Arc width in CSS pixels: clearly thicker than the 1px dashed ghost arc beside it. */
const ARC_WIDTH_PX = 3;
const ARC_INITIAL_CAPACITY_POINTS = 96;

/** Packs lifted points into a reusable scratch array (grown only when it is too small). */
function packLiftedPoints(scratch: Float32Array, points: readonly Vec3[], yLift: number): Float32Array {
  const out = scratch.length >= points.length * 3 ? scratch : new Float32Array(points.length * 3 * 2);
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i]!;
    out[i * 3] = pt.x;
    out[i * 3 + 1] = pt.y + yLift;
    out[i * 3 + 2] = pt.z;
  }
  return out;
}

/**
 * Writes lifted arc points into the geometry's reusable position attribute
 * (no `setAttribute` per update, so no leaked GL buffers). Returns the packed coords.
 */
function writePointsToGeometry(geometry: THREE.BufferGeometry, points: readonly Vec3[], yLift: number): Float32Array {
  const coords = new Float32Array(points.length * 3);
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i]!;
    coords[i * 3] = pt.x;
    coords[i * 3 + 1] = pt.y + yLift;
    coords[i * 3 + 2] = pt.z;
  }
  writeDynamicPositions(geometry, coords);
  return coords;
}

export function createTrajectoryOverlay(): TrajectoryOverlayHandle {
  const group = new THREE.Group();
  group.name = 'trajectory-overlay-group';

  // 1. Live wind-uncorrected gravity parabola arc
  const arc = createThickLine({
    name: 'aim-preview-arc',
    maxPoints: ARC_INITIAL_CAPACITY_POINTS,
    widthPx: ARC_WIDTH_PX,
    color: SAFE_ARC_COLOR,
    opacity: 0.92,
  });
  const arcLine = arc.line;
  const arcMat = arc.material;
  arcLine.renderOrder = OVERLAY_RENDER_ORDER.aimArc;
  group.add(arcLine);

  // 2. Tight Howitzer landing reticle + optional MLRS Salvo dispersion ring
  const reticleGroup = new THREE.Group();
  reticleGroup.name = 'aim-landing-reticle';
  reticleGroup.visible = false;

  const reticleMat = new THREE.MeshBasicMaterial({
    color: SAFE_RETICLE_COLOR,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
  });
  const outerRingGeo = new THREE.RingGeometry(1.15, 1.65, 28);
  outerRingGeo.rotateX(-Math.PI / 2);
  const outerRing = new THREE.Mesh(outerRingGeo, reticleMat);
  outerRing.renderOrder = OVERLAY_RENDER_ORDER.aimReticle;
  reticleGroup.add(outerRing);

  const centerDotGeo = new THREE.CircleGeometry(0.28, 12);
  centerDotGeo.rotateX(-Math.PI / 2);
  const centerDot = new THREE.Mesh(centerDotGeo, reticleMat);
  centerDot.renderOrder = OVERLAY_RENDER_ORDER.aimReticle;
  reticleGroup.add(centerDot);

  const ticksPositions = new Float32Array([
    -2.5, 0, 0, -1.7, 0, 0,
    1.7, 0, 0, 2.5, 0, 0,
    0, 0, -2.5, 0, 0, -1.7,
    0, 0, 1.7, 0, 0, 2.5,
  ]);
  const ticksGeo = new THREE.BufferGeometry();
  ticksGeo.setAttribute('position', new THREE.BufferAttribute(ticksPositions, 3));
  const ticksMat = new THREE.LineBasicMaterial({
    color: SAFE_RETICLE_COLOR,
    transparent: true,
    opacity: 0.9,
  });
  const ticks = new THREE.LineSegments(ticksGeo, ticksMat);
  ticks.renderOrder = OVERLAY_RENDER_ORDER.aimReticle;
  reticleGroup.add(ticks);

  // Translucent MLRS Salvo dispersion footprint (subtle fill disc + crisp outer rim + inner half-ring)
  const salvoRingGroup = new THREE.Group();
  salvoRingGroup.name = 'mlrs-salvo-dispersion-ring';
  salvoRingGroup.visible = false;

  // Draped on the terrain each update (was a flat disc, half-buried on slopes -> a "C").
  // The faint fill is a coarse fan, so it also skips the depth test to never be swallowed.
  const salvoFillGeo = new THREE.CircleGeometry(0.96, 48);
  salvoFillGeo.rotateX(-Math.PI / 2);
  const salvoFillMat = new THREE.MeshBasicMaterial({
    color: SAFE_ARC_COLOR,
    transparent: true,
    opacity: 0.14,
    side: THREE.DoubleSide,
    depthWrite: false,
    depthTest: false,
  });
  const salvoFill = new THREE.Mesh(salvoFillGeo, salvoFillMat);
  salvoFill.renderOrder = OVERLAY_RENDER_ORDER.salvoRing;
  salvoRingGroup.add(salvoFill);

  const salvoRingGeo = new THREE.RingGeometry(0.94, 1.0, 48);
  salvoRingGeo.rotateX(-Math.PI / 2);
  const salvoRingMat = new THREE.MeshBasicMaterial({
    color: SAFE_ARC_COLOR,
    transparent: true,
    opacity: 0.62,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const salvoRing = new THREE.Mesh(salvoRingGeo, salvoRingMat);
  salvoRing.renderOrder = OVERLAY_RENDER_ORDER.salvoRing;
  salvoRingGroup.add(salvoRing);

  const salvoInnerRingGeo = new THREE.RingGeometry(0.49, 0.51, 36);
  salvoInnerRingGeo.rotateX(-Math.PI / 2);
  const salvoInnerRingMat = new THREE.MeshBasicMaterial({
    color: SAFE_ARC_COLOR,
    transparent: true,
    opacity: 0.28,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const salvoInnerRing = new THREE.Mesh(salvoInnerRingGeo, salvoInnerRingMat);
  salvoInnerRing.renderOrder = OVERLAY_RENDER_ORDER.salvoRing;
  salvoRingGroup.add(salvoInnerRing);

  reticleGroup.add(salvoRingGroup);
  const salvoDrapes = [
    makeDrapeable(salvoFillGeo),
    makeDrapeable(salvoRingGeo),
    makeDrapeable(salvoInnerRingGeo),
  ];

  // Translucent 38 m Chaff Cloud coverage preview ring (draped in place, zero per-update allocations)
  const chaffRingGroup = new THREE.Group();
  chaffRingGroup.name = 'chaff-cloud-preview-ring';
  chaffRingGroup.visible = false;

  const chaffFillGeo = new THREE.CircleGeometry(0.985, 72);
  chaffFillGeo.rotateX(-Math.PI / 2);
  const chaffFillMat = new THREE.MeshBasicMaterial({
    color: CHAFF_ARC_COLOR,
    transparent: true,
    opacity: 0.11,
    side: THREE.DoubleSide,
    depthWrite: false,
    depthTest: false,
  });
  const chaffFill = new THREE.Mesh(chaffFillGeo, chaffFillMat);
  chaffFill.renderOrder = OVERLAY_RENDER_ORDER.salvoRing;
  chaffRingGroup.add(chaffFill);

  const chaffRingGeo = new THREE.RingGeometry(0.975, 1.0, 72);
  chaffRingGeo.rotateX(-Math.PI / 2);
  const chaffRingMat = new THREE.MeshBasicMaterial({
    color: CHAFF_ARC_COLOR,
    transparent: true,
    opacity: 0.78,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const chaffRing = new THREE.Mesh(chaffRingGeo, chaffRingMat);
  chaffRing.renderOrder = OVERLAY_RENDER_ORDER.salvoRing;
  chaffRingGroup.add(chaffRing);

  const chaffInnerRingGeo = new THREE.RingGeometry(0.495, 0.505, 48);
  chaffInnerRingGeo.rotateX(-Math.PI / 2);
  const chaffInnerRingMat = new THREE.MeshBasicMaterial({
    color: CHAFF_ARC_COLOR,
    transparent: true,
    opacity: 0.25,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const chaffInnerRing = new THREE.Mesh(chaffInnerRingGeo, chaffInnerRingMat);
  chaffInnerRing.renderOrder = OVERLAY_RENDER_ORDER.salvoRing;
  chaffRingGroup.add(chaffInnerRing);

  reticleGroup.add(chaffRingGroup);
  const chaffDrapes = [
    makeDrapeable(chaffFillGeo),
    makeDrapeable(chaffRingGeo),
    makeDrapeable(chaffInnerRingGeo),
  ];

  group.add(reticleGroup);

  // 3. Clip Risk warning marker (red X + ring at ridge clip or friendly splash point)
  const clipMarker = new THREE.Group();
  clipMarker.name = 'clip-risk-marker';
  clipMarker.visible = false;

  const clipRingGeo = new THREE.RingGeometry(1.5, 2.1, 24);
  clipRingGeo.rotateX(-Math.PI / 2);
  const clipMat = new THREE.MeshBasicMaterial({
    color: RISK_COLOR,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
  });
  const clipRing = new THREE.Mesh(clipRingGeo, clipMat);
  clipRing.renderOrder = OVERLAY_RENDER_ORDER.clipRiskMarker;
  clipMarker.add(clipRing);

  const crossPositions = new Float32Array([
    -1.6, 0, -1.6, 1.6, 0, 1.6,
    -1.6, 0, 1.6, 1.6, 0, -1.6,
  ]);
  const crossGeo = new THREE.BufferGeometry();
  crossGeo.setAttribute('position', new THREE.BufferAttribute(crossPositions, 3));
  const crossMat = new THREE.LineBasicMaterial({
    color: RISK_COLOR,
    transparent: true,
    opacity: 0.95,
  });
  const crossLines = new THREE.LineSegments(crossGeo, crossMat);
  crossLines.renderOrder = OVERLAY_RENDER_ORDER.clipRiskMarker;
  clipMarker.add(crossLines);
  group.add(clipMarker);

  // 4. Faint dotted ghost arc of active Unit's previous firing solution
  const ghostGeo = new THREE.BufferGeometry();
  writeDynamicPositions(ghostGeo, new Float32Array(0));
  const ghostMat = new THREE.LineDashedMaterial({
    color: GHOST_COLOR,
    dashSize: 1.6,
    gapSize: 1.4,
    transparent: true,
    opacity: 0.44,
  });
  const ghostLine = new THREE.Line(ghostGeo, ghostMat);
  ghostLine.name = 'previous-shot-ghost-arc';
  ghostLine.frustumCulled = false;
  ghostLine.renderOrder = OVERLAY_RENDER_ORDER.ghostArc;
  ghostLine.visible = false;
  group.add(ghostLine);

  const ghostReticleGeo = new THREE.RingGeometry(0.9, 1.3, 24);
  ghostReticleGeo.rotateX(-Math.PI / 2);
  const ghostReticleMat = new THREE.MeshBasicMaterial({
    color: GHOST_COLOR,
    transparent: true,
    opacity: 0.35,
    side: THREE.DoubleSide,
  });
  const ghostReticle = new THREE.Mesh(ghostReticleGeo, ghostReticleMat);
  ghostReticle.visible = false;
  ghostReticle.renderOrder = OVERLAY_RENDER_ORDER.ghostArc;
  group.add(ghostReticle);

  let arcCoords: Float32Array = new Float32Array(ARC_INITIAL_CAPACITY_POINTS * 3);

  return {
    group,
    arcLine,
    reticleGroup,
    salvoRingGroup,
    chaffRingGroup,
    clipMarker,
    ghostLine,

    update(input: TrajectoryOverlayInput): void {
      const hasLivePreview =
        input.showPreview && input.preview !== null && input.preview.points.length >= 2;
      const hasGhost =
        input.showPreview &&
        input.showGhostArc &&
        input.ghostArcPoints !== null &&
        input.ghostArcPoints.length >= 2;
      const isChaffOrdnance = input.ordnance === 'chaff';

      group.visible = hasLivePreview || hasGhost;

      if (hasLivePreview && input.preview) {
        const preview = input.preview;
        arcLine.visible = true;
        arcCoords = packLiftedPoints(arcCoords, preview.points, 0.14);
        arc.setPoints(arcCoords, preview.points.length);

        const isRisk = preview.clipRisk.hasRisk;
        const arcColor = isRisk ? RISK_COLOR : isChaffOrdnance ? CHAFF_ARC_COLOR : SAFE_ARC_COLOR;
        const reticleColor = isRisk
          ? RISK_COLOR
          : isChaffOrdnance
            ? CHAFF_RETICLE_COLOR
            : SAFE_RETICLE_COLOR;
        arcMat.color.set(arcColor);
        reticleMat.color.set(reticleColor);
        ticksMat.color.set(reticleColor);
        salvoFillMat.color.set(arcColor);
        salvoRingMat.color.set(arcColor);
        salvoInnerRingMat.color.set(arcColor);
        chaffFillMat.color.set(arcColor);
        chaffRingMat.color.set(arcColor);
        chaffInnerRingMat.color.set(arcColor);

        if (preview.landingPoint && !preview.outOfBounds) {
          reticleGroup.visible = true;
          reticleGroup.position.set(
            preview.landingPoint.x,
            preview.landingPoint.y + 0.16,
            preview.landingPoint.z,
          );
          const ringOrigin = {
            x: preview.landingPoint.x,
            y: reticleGroup.position.y,
            z: preview.landingPoint.z,
          };
          const terrain = input.terrain ?? null;

          if (
            !isChaffOrdnance &&
            preview.salvoDispersionRadiusMeters !== null &&
            preview.salvoDispersionRadiusMeters > 0
          ) {
            salvoRingGroup.visible = true;
            const radius = preview.salvoDispersionRadiusMeters;
            // Scale X/Z only; local Y carries the per-vertex terrain drape (world metres).
            salvoRingGroup.scale.set(radius, 1, radius);
            for (const drape of salvoDrapes) {
              drapeUnitCircle(drape, ringOrigin, radius, terrain, SALVO_DRAPE_LIFT);
            }
          } else {
            salvoRingGroup.visible = false;
          }

          if (isChaffOrdnance && CHAFF_CONFIG.cloudRadiusMeters > 0) {
            chaffRingGroup.visible = true;
            const radius = CHAFF_CONFIG.cloudRadiusMeters;
            chaffRingGroup.scale.set(radius, 1, radius);
            for (const drape of chaffDrapes) {
              drapeUnitCircle(drape, ringOrigin, radius, terrain, SALVO_DRAPE_LIFT);
            }
          } else {
            chaffRingGroup.visible = false;
          }
        } else {
          reticleGroup.visible = false;
          salvoRingGroup.visible = false;
          chaffRingGroup.visible = false;
        }

        if (isRisk && preview.clipRisk.clipPoint) {
          clipMarker.visible = true;
          clipMarker.position.set(
            preview.clipRisk.clipPoint.x,
            preview.clipRisk.clipPoint.y + 0.35,
            preview.clipRisk.clipPoint.z,
          );
        } else {
          clipMarker.visible = false;
        }
      } else {
        arcLine.visible = false;
        reticleGroup.visible = false;
        salvoRingGroup.visible = false;
        chaffRingGroup.visible = false;
        clipMarker.visible = false;
      }

      if (hasGhost && input.ghostArcPoints) {
        ghostLine.visible = true;
        const ghostCoords = writePointsToGeometry(ghostGeo, input.ghostArcPoints, 0.1);
        // Line.computeLineDistances() would allocate a fresh lineDistance attribute (GL leak).
        writeDynamicLineDistances(ghostGeo, ghostCoords);

        const lastPt = input.ghostArcPoints[input.ghostArcPoints.length - 1]!;
        ghostReticle.visible = true;
        ghostReticle.position.set(lastPt.x, lastPt.y + 0.12, lastPt.z);
      } else {
        ghostLine.visible = false;
        ghostReticle.visible = false;
      }
    },

    dispose(): void {
      arc.dispose();
      outerRingGeo.dispose();
      centerDotGeo.dispose();
      reticleMat.dispose();
      ticksGeo.dispose();
      ticksMat.dispose();
      salvoFillGeo.dispose();
      salvoFillMat.dispose();
      salvoRingGeo.dispose();
      salvoRingMat.dispose();
      salvoInnerRingGeo.dispose();
      salvoInnerRingMat.dispose();
      chaffFillGeo.dispose();
      chaffFillMat.dispose();
      chaffRingGeo.dispose();
      chaffRingMat.dispose();
      chaffInnerRingGeo.dispose();
      chaffInnerRingMat.dispose();
      clipRingGeo.dispose();
      clipMat.dispose();
      crossGeo.dispose();
      crossMat.dispose();
      ghostGeo.dispose();
      ghostMat.dispose();
      ghostReticleGeo.dispose();
      ghostReticleMat.dispose();
    },
  };
}
