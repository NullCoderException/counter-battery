import * as THREE from 'three';
import type {
  RevealClosestMiss,
  RevealOverlayModel,
  RevealStep,
  RevealUnitMarker,
} from '../contracts/client';
import {
  hasRadar,
  unitDisplayName,
  type FactionSide,
  type TerrainView,
  type Vec2,
  type Vec3,
} from '../contracts/sim';
import { createThickLine, type ThickLineHandle } from './thick-line';
import { sampleRenderTerrainHeight } from './unit-mesh';

/**
 * Post-match Reveal layers (issue #79): a static overlay of the whole match, drawn in Inspect
 * Battlefield once the match is over.
 *
 * It draws only what the `RevealOverlayModel` holds, and `src/app/` can only build that model
 * from `getRevealedHistory()` after the match is decided, so this overlay is empty for the whole
 * of live play (ADR-0001).
 *
 * A model that carries a Reveal Step (issue #85) also gets that turn's shot arcs and the intel
 * issued during it, still in Reveal colours.
 *
 * Everything is built once per model and freed when the model changes (another Reveal Step,
 * Reveal switched off, New Match) or on `dispose()`; nothing is allocated per frame.
 */
export interface RevealOverlayHandle {
  readonly group: THREE.Group;
  sync(model: RevealOverlayModel | null, terrain: TerrainView): void;
  /** Text of every floating label currently shown. */
  getLabels(): readonly string[];
  dispose(): void;
}

/**
 * Violet, pale cyan and lime appear in no live intel overlay (Origin Zones and Impact Contacts
 * are rose to amber, EM Origin Zones hot magenta, the Deployment Zone tan), so Reveal layers
 * cannot be mistaken for live intel. The HUD legend in `src/ui/hud.css` uses the same three colours.
 */
export const REVEAL_COLORS = {
  enemy: '#c084fc',
  player: '#67e8f9',
  closestMiss: '#bef264',
} as const;

/** Above every live overlay tier (`OVERLAY_RENDER_ORDER` tops out at the aim arc). */
const RENDER_ORDER = {
  intel: 29,
  track: 30,
  impact: 31,
  marker: 32,
  closestMiss: 33,
  label: 34,
} as const;

const GROUND_OFFSET_METERS = 0.5;
const BEACON_HEIGHT_METERS = 16;
const MISS_LINK_SAMPLES = 24;
const ZONE_OUTLINE_SAMPLES = 48;

const sideColor = (side: FactionSide, viewerSide: FactionSide): string =>
  side === viewerSide ? REVEAL_COLORS.player : REVEAL_COLORS.enemy;

export function formatRevealUnitLabel(unit: RevealUnitMarker): string {
  const name = unitDisplayName(unit.unitId, unit.unitClass).toUpperCase();
  return unit.destroyed ? `ENEMY ${name} · WRECK` : `ENEMY ${name} · ${unit.hp}/${unit.maxHp} HP`;
}

/** One decimal, the same figure the HUD Reveal panel shows. */
export function formatClosestMissLabel(miss: RevealClosestMiss): string {
  const name = unitDisplayName(miss.targetUnitId, miss.targetUnitClass).toUpperCase();
  return `CLOSEST MISS · ${name} · ${miss.distanceMeters.toFixed(1)} m`;
}

const LABEL_FONT = '800 28px system-ui, -apple-system, sans-serif';
const LABEL_HEIGHT_PX = 72;
const LABEL_HEIGHT_METERS = 5;
/** Width used for layout when no canvas is available (headless tests). */
const LABEL_FALLBACK_ASPECT = 7;

/** Texture sized to its text, so labels of any length keep the same letter size. */
function createLabelTexture(label: string, color: string): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  if (typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('jsdom')) {
    return null;
  }
  const canvas = document.createElement('canvas');
  const measure = canvas.getContext('2d');
  if (!measure) return null;
  measure.font = LABEL_FONT;
  canvas.width = Math.ceil(measure.measureText(label).width) + 56;
  canvas.height = LABEL_HEIGHT_PX;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const pad = 6;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.beginPath();
  ctx.roundRect(pad, pad, canvas.width - pad * 2, canvas.height - pad * 2, 16);
  ctx.fillStyle = 'rgba(14, 19, 27, 0.92)';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = color;
  ctx.stroke();

  ctx.font = LABEL_FONT;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, canvas.width / 2, canvas.height / 2 + 1);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export function createRevealOverlay(): RevealOverlayHandle {
  const group = new THREE.Group();
  group.name = 'reveal-overlay';
  group.visible = false;

  let currentModel: RevealOverlayModel | null = null;
  let labels: string[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const instancedMeshes: THREE.InstancedMesh[] = [];
  const thickLines: ThickLineHandle[] = [];

  const clear = (): void => {
    group.clear();
    for (const mesh of instancedMeshes) mesh.dispose();
    for (const line of thickLines) line.dispose();
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    for (const t of textures) t.dispose();
    instancedMeshes.length = 0;
    thickLines.length = 0;
    geometries.length = 0;
    materials.length = 0;
    textures.length = 0;
    labels = [];
  };

  const flatMaterial = (color: string, opacity: number, depthTest: boolean): THREE.MeshBasicMaterial => {
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      side: THREE.DoubleSide,
      depthWrite: false,
      depthTest,
    });
    materials.push(mat);
    return mat;
  };

  const groundY = (terrain: TerrainView, x: number, z: number): number =>
    sampleRenderTerrainHeight(terrain, x, z) + GROUND_OFFSET_METERS;

  /** One draw call for every copy of a flat ground shape. */
  const addGroundInstances = (
    name: string,
    geometry: THREE.BufferGeometry,
    color: string,
    opacity: number,
    points: readonly Vec2[],
    terrain: TerrainView,
    renderOrder: number,
  ): void => {
    geometries.push(geometry);
    if (points.length === 0) return;
    // No depth test: a marker at the bottom of a crater bowl must not be clipped by its rim.
    const mesh = new THREE.InstancedMesh(geometry, flatMaterial(color, opacity, false), points.length);
    mesh.name = name;
    mesh.renderOrder = renderOrder;
    mesh.frustumCulled = false;
    const matrix = new THREE.Matrix4();
    points.forEach((p, i) => {
      matrix.makeTranslation(p.x, groundY(terrain, p.x, p.z), p.z);
      mesh.setMatrixAt(i, matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    instancedMeshes.push(mesh);
    group.add(mesh);
  };

  const addThickLine = (
    name: string,
    points: readonly Vec2[],
    color: string,
    widthPx: number,
    terrain: TerrainView,
    renderOrder: number,
  ): void => {
    addThickLine3d(
      name,
      points.map((p) => ({ x: p.x, y: groundY(terrain, p.x, p.z), z: p.z })),
      color,
      widthPx,
      renderOrder,
    );
  };

  /** A line through world points as given, not draped on the ground. */
  const addThickLine3d = (
    name: string,
    points: readonly Vec3[],
    color: string,
    widthPx: number,
    renderOrder: number,
  ): void => {
    if (points.length < 2) return;
    const coords = new Float32Array(points.length * 3);
    points.forEach((p, i) => {
      coords[i * 3] = p.x;
      coords[i * 3 + 1] = p.y;
      coords[i * 3 + 2] = p.z;
    });
    const line = createThickLine({
      name,
      maxPoints: points.length,
      widthPx,
      color,
      opacity: 0.95,
      depthWrite: false,
    });
    line.setPoints(coords, points.length);
    line.line.visible = true;
    line.line.renderOrder = renderOrder;
    thickLines.push(line);
    group.add(line.line);
  };

  const addLabel = (name: string, label: string, color: string, position: Vec3): void => {
    const texture = createLabelTexture(label, color);
    if (texture) textures.push(texture);
    const mat = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      opacity: 0.97,
      depthTest: false,
      depthWrite: false,
    });
    materials.push(mat);
    const sprite = new THREE.Sprite(mat);
    sprite.name = name;
    sprite.userData = { label };
    sprite.position.set(position.x, position.y, position.z);
    const aspect = texture
      ? (texture.image as HTMLCanvasElement).width / LABEL_HEIGHT_PX
      : LABEL_FALLBACK_ASPECT;
    sprite.scale.set(LABEL_HEIGHT_METERS * aspect, LABEL_HEIGHT_METERS, 1);
    sprite.renderOrder = RENDER_ORDER.label;
    labels.push(label);
    group.add(sprite);
  };

  const build = (model: RevealOverlayModel, terrain: TerrainView): void => {
    const viewerSide: FactionSide = model.viewerSide ?? 'north';
    // Scoot tracks for both sides, with a disc where each Scoot ended.
    for (const side of ['north', 'south'] as const) {
      const tracks = model.scootTracks.filter((t) => t.side === side && t.waypoints.length >= 2);
      tracks.forEach((track, i) => {
        addThickLine(
          `reveal-scoot-track-${side}-${i}`,
          track.waypoints,
          sideColor(side, viewerSide),
          2.5,
          terrain,
          RENDER_ORDER.track,
        );
      });
      const endGeo = new THREE.CircleGeometry(1.1, 16);
      endGeo.rotateX(-Math.PI / 2);
      addGroundInstances(
        `reveal-scoot-ends-${side}`,
        endGeo,
        sideColor(side, viewerSide),
        0.95,
        tracks.map((t) => t.waypoints[t.waypoints.length - 1]!),
        terrain,
        RENDER_ORDER.track,
      );

      // Impact points: a flat diamond, unlike the round rings of live Impact Contacts.
      const impactGeo = new THREE.RingGeometry(0.9, 1.9, 4);
      impactGeo.rotateX(-Math.PI / 2);
      addGroundInstances(
        `reveal-impacts-${side}`,
        impactGeo,
        sideColor(side, viewerSide),
        0.9,
        model.impacts.filter((p) => p.side === side).map((p) => p.position),
        terrain,
        RENDER_ORDER.impact,
      );
    }

    // Enemy final positions: ground ring, a tall beacon readable from across the table, a label.
    if (model.enemyUnits.length > 0) {
      const ringGeo = new THREE.RingGeometry(4.2, 5.2, 40);
      ringGeo.rotateX(-Math.PI / 2);
      const beaconGeo = new THREE.CylinderGeometry(0.3, 0.3, BEACON_HEIGHT_METERS, 8);
      geometries.push(ringGeo, beaconGeo);
      const ringMat = flatMaterial(REVEAL_COLORS.enemy, 0.95, false);
      const wreckRingMat = flatMaterial(REVEAL_COLORS.enemy, 0.5, false);
      const beaconMat = flatMaterial(REVEAL_COLORS.enemy, 0.7, true);
      for (const unit of model.enemyUnits) {
        const y = groundY(terrain, unit.position.x, unit.position.z);
        const ring = new THREE.Mesh(ringGeo, unit.destroyed ? wreckRingMat : ringMat);
        ring.name = `reveal-enemy-ring-${unit.unitId}`;
        ring.position.set(unit.position.x, y, unit.position.z);
        ring.renderOrder = RENDER_ORDER.marker;
        const beacon = new THREE.Mesh(beaconGeo, beaconMat);
        beacon.name = `reveal-enemy-beacon-${unit.unitId}`;
        beacon.position.set(unit.position.x, y + BEACON_HEIGHT_METERS / 2, unit.position.z);
        beacon.renderOrder = RENDER_ORDER.marker;
        group.add(ring, beacon);
        addLabel(`reveal-enemy-label-${unit.unitId}`, formatRevealUnitLabel(unit), REVEAL_COLORS.enemy, {
          x: unit.position.x,
          y: y + BEACON_HEIGHT_METERS + 3,
          z: unit.position.z,
        });
      }
    }

    // The player's closest miss to each enemy Unit: ring on the impact, a line to where the
    // Unit stood at that moment, and the distance.
    if (model.closestMisses.length > 0) {
      const missGeo = new THREE.RingGeometry(2.6, 3.4, 32);
      missGeo.rotateX(-Math.PI / 2);
      geometries.push(missGeo);
      const missMat = flatMaterial(REVEAL_COLORS.closestMiss, 0.98, false);
      // One shot can be the closest miss to more than one Unit: stack those labels.
      const labelsAtImpact = new Map<string, number>();
      for (const miss of model.closestMisses) {
        const stackIndex = labelsAtImpact.get(miss.projectileId) ?? 0;
        labelsAtImpact.set(miss.projectileId, stackIndex + 1);
        const from = miss.impactPosition;
        const to = miss.targetPosition;
        const y = groundY(terrain, from.x, from.z);
        const ring = new THREE.Mesh(missGeo, missMat);
        ring.name = `reveal-closest-miss-ring-${miss.targetUnitId}`;
        ring.position.set(from.x, y, from.z);
        ring.renderOrder = RENDER_ORDER.closestMiss;
        group.add(ring);

        const link: Vec2[] = [];
        for (let i = 0; i <= MISS_LINK_SAMPLES; i += 1) {
          const t = i / MISS_LINK_SAMPLES;
          link.push({ x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t });
        }
        addThickLine(
          `reveal-closest-miss-link-${miss.targetUnitId}`,
          link,
          REVEAL_COLORS.closestMiss,
          3,
          terrain,
          RENDER_ORDER.closestMiss,
        );
        addLabel(
          `reveal-closest-miss-label-${miss.targetUnitId}`,
          formatClosestMissLabel(miss),
          REVEAL_COLORS.closestMiss,
          { x: from.x, y: y + 6.5 + stackIndex * LABEL_HEIGHT_METERS * 1.7, z: from.z },
        );
      }
    }
  };

  /** Reveal Step extras (issue #85): that turn's shot arcs and the intel issued during it. */
  const buildStepLayers = (
    step: RevealStep,
    terrain: TerrainView,
    viewerSide: FactionSide,
  ): void => {
    step.shotArcs.forEach((arc, i) => {
      addThickLine3d(
        `reveal-shot-arc-${arc.side}-${i}`,
        arc.points,
        sideColor(arc.side, viewerSide),
        2,
        RENDER_ORDER.track,
      );
    });

    // Issued Origin Zones: a bare outline in the observer's Reveal colour, unlike the filled
    // rose-to-amber discs of live Origin Zones. An EM Origin Zone gets a second ring inside, as
    // it has in live play.
    step.issuedOriginZones.forEach((zone, i) => {
      const addOutline = (name: string, radiusMeters: number): void => {
        const outline: Vec2[] = [];
        for (let k = 0; k <= ZONE_OUTLINE_SAMPLES; k += 1) {
          const angle = (k / ZONE_OUTLINE_SAMPLES) * Math.PI * 2;
          outline.push({
            x: zone.center.x + Math.cos(angle) * radiusMeters,
            z: zone.center.z + Math.sin(angle) * radiusMeters,
          });
        }
        addThickLine(
          name,
          outline,
          sideColor(zone.observerSide, viewerSide),
          2,
          terrain,
          RENDER_ORDER.intel,
        );
      };
      addOutline(`reveal-issued-origin-zone-${zone.observerSide}-${i}`, zone.radiusMeters);
      if (hasRadar(zone.unitClass)) {
        addOutline(`reveal-issued-em-ring-${zone.observerSide}-${i}`, zone.radiusMeters * 0.9);
      }
    });

    for (const side of ['north', 'south'] as const) {
      const contactGeo = new THREE.RingGeometry(3.4, 3.9, 6);
      contactGeo.rotateX(-Math.PI / 2);
      addGroundInstances(
        `reveal-issued-impact-contacts-${side}`,
        contactGeo,
        sideColor(side, viewerSide),
        0.85,
        step.issuedImpactContacts.filter((c) => c.observerSide === side).map((c) => c.position),
        terrain,
        RENDER_ORDER.intel,
      );
    }
  };

  return {
    group,

    sync(model: RevealOverlayModel | null, terrain: TerrainView): void {
      if (model === currentModel) return;
      clear();
      currentModel = model;
      group.visible = model !== null;
      if (model) {
        build(model, terrain);
        if (model.step) buildStepLayers(model.step, terrain, model.viewerSide ?? 'north');
      }
    },

    getLabels(): readonly string[] {
      return labels;
    },

    dispose(): void {
      clear();
      currentModel = null;
      group.visible = false;
    },
  };
}
