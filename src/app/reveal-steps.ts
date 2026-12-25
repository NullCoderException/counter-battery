import type {
  RevealIssuedImpactContact,
  RevealIssuedOriginZone,
  RevealImpactPoint,
  RevealOverlayModel,
  RevealStepAction,
  RevealStepUnit,
  RevealScootTrack,
  RevealShotArc,
} from '../contracts/client';
import {
  BALLISTICS_CONFIG,
  UNIT_PROFILES,
  isChaff,
  type DestroyedWreckView,
  type FactionView,
  type RevealedMatchHistory,
  type RevealedProjectile,
  type RevealedUnitState,
  type TerrainView,
  type Vec3,
} from '../contracts/sim';
import { revealedPipCost } from './reveal-model';

/**
 * Reveal Steps: a finished match turn by turn (issue #85), on top of the static Reveal (issue #79).
 *
 * Step 0 is the match start and step `n` is the state at the end of the `n`th recorded turn
 * (`history.turns[n - 1]`). Like the Reveal itself, everything here takes a
 * `RevealedMatchHistory`, which the engine withholds until the match is decided (ADR-0001).
 */
export function revealStepCount(history: RevealedMatchHistory): number {
  return history.turns.length;
}

const clampStep = (history: RevealedMatchHistory, stepIndex: number): number =>
  Math.max(0, Math.min(history.turns.length, Math.trunc(stepIndex)));

/** True Unit states at the end of a step. A turn recorded without states keeps the previous ones. */
function unitsAtStep(
  history: RevealedMatchHistory,
  stepIndex: number,
): readonly RevealedUnitState[] {
  for (let i = stepIndex - 1; i >= 0; i -= 1) {
    const units = history.turns[i]!.unitsAtEnd;
    if (units.length > 0) return units;
  }
  return history.initialUnits;
}

const ARC_SAMPLES = 24;

/** Samples the closed-form flight recorded for a projectile, launch to impact. */
export function sampleShotArc(projectile: RevealedProjectile): Vec3[] {
  const flightSec = Math.max(0, projectile.impactTimeSec - projectile.launchTimeSec);
  const g = BALLISTICS_CONFIG.gravityMetersPerSecSq;
  const { origin, initialVelocity: v, windAccel } = projectile;
  const points: Vec3[] = [];
  for (let i = 0; i <= ARC_SAMPLES; i += 1) {
    const t = (flightSec * i) / ARC_SAMPLES;
    points.push({
      x: origin.x + v.x * t + 0.5 * windAccel.x * t * t,
      y: origin.y + v.y * t - 0.5 * g * t * t,
      z: origin.z + v.z * t + 0.5 * windAccel.z * t * t,
    });
  }
  // End exactly on the recorded impact, so the arc meets its impact marker.
  if (!projectile.outOfBounds) points[points.length - 1] = { ...projectile.impactPosition };
  return points;
}

/**
 * The Reveal model for one Reveal Step: that turn's Scoots, shots, issued intel and damage, and
 * every Unit where it stood when the turn ended. `whole` is the whole-match model of the same
 * history; its closest misses and damage log are narrowed to the step.
 */
export function buildRevealStepModel(
  history: RevealedMatchHistory,
  whole: RevealOverlayModel,
  stepIndex: number,
): RevealOverlayModel {
  const index = clampStep(history, stepIndex);
  const turn = index > 0 ? history.turns[index - 1]! : null;

  const units: RevealStepUnit[] = unitsAtStep(history, index).map((u) => ({
    unitId: u.unitId,
    side: u.side,
    unitClass: u.unitClass,
    position: u.position,
    hp: Math.max(0, u.hp),
    maxHp: UNIT_PROFILES[u.unitClass].maxHp,
    destroyed: u.hp <= 0,
  }));

  const scootTracks: RevealScootTrack[] = [];
  const impacts: RevealImpactPoint[] = [];
  const shotArcs: RevealShotArc[] = [];
  const projectileIds = new Set<string>();
  const actions: RevealStepAction[] = [];
  for (const action of turn?.actions ?? []) {
    const unitClass = units.find((u) => u.unitId === action.unitId)?.unitClass;
    if (unitClass) {
      actions.push({
        type: action.type === 'fire' && isChaff(action.ordnanceType) ? 'chaff' : action.type,
        unitId: action.unitId,
        unitClass,
        commandPipCost: revealedPipCost(action),
      });
    }
    if (action.type === 'reload' || action.type === 'overclock') continue;
    if (action.type === 'scoot') {
      scootTracks.push({
        unitId: action.unitId,
        side: action.side,
        turnNumber: turn!.turnNumber,
        waypoints: action.waypoints,
      });
      continue;
    }
    for (const projectile of action.projectiles) {
      projectileIds.add(projectile.projectileId);
      shotArcs.push({
        projectileId: projectile.projectileId,
        side: action.side,
        points: sampleShotArc(projectile),
      });
      if (projectile.outOfBounds || isChaff(action.ordnanceType)) continue;
      impacts.push({
        projectileId: projectile.projectileId,
        side: action.side,
        turnNumber: turn!.turnNumber,
        position: projectile.impactPosition,
      });
    }
  }

  const viewerSide = whole.viewerSide ?? 'north';
  const issuedOriginZones: RevealIssuedOriginZone[] = [];
  const issuedImpactContacts: RevealIssuedImpactContact[] = [];
  if (turn) {
    for (const observerSide of ['north', 'south'] as const) {
      const issued = turn.intelIssued[observerSide];
      for (const zone of issued.originZones) {
        issuedOriginZones.push({
          observerSide,
          unitClass: zone.unitClass,
          center: zone.center,
          radiusMeters: zone.radiusMeters,
        });
      }
      for (const contact of issued.impactContacts) {
        issuedImpactContacts.push({ observerSide, position: contact.position });
      }
    }
  }

  return {
    viewerSide,
    enemyUnits: units.filter((u) => u.side !== viewerSide),
    scootTracks,
    impacts,
    closestMisses: whole.closestMisses.filter((m) => projectileIds.has(m.projectileId)),
    damageLog: turn
      ? whole.damageLog.filter(
          (d) => d.turnNumber === turn.turnNumber && d.actingSide === turn.side,
        )
      : [],
    pipSpends: whole.pipSpends,
    radarLosses: (turn?.radarLost ?? []).map((side) => ({ side, turnNumber: turn!.turnNumber })),
    step: {
      stepIndex: index,
      turnNumber: turn?.turnNumber ?? 0,
      side: turn?.side ?? null,
      wind: turn?.wind ?? null,
      units,
      shotArcs,
      actions,
      commandPipsSpent: turn?.commandPipsSpent ?? 0,
      issuedOriginZones,
      issuedImpactContacts,
    },
  };
}

/**
 * The heightmap as it was at the end of a step: the pristine `initialHeights` with every crater
 * recorded up to that step applied in order. Nothing is stored per turn.
 */
export function revealStepTerrainHeights(
  history: RevealedMatchHistory,
  terrain: TerrainView,
  stepIndex: number,
): Float32Array {
  const index = clampStep(history, stepIndex);
  const heights = new Float32Array(terrain.initialHeights);
  const cols = terrain.gridVertices;
  for (let i = 0; i < index; i += 1) {
    for (const action of history.turns[i]!.actions) {
      if (action.type !== 'fire') continue;
      for (const projectile of action.projectiles) {
        const patch = projectile.craterPatch;
        if (!patch) continue;
        const { minIx, maxIx, minIz, maxIz } = patch.dirtyRect;
        const patchCols = maxIx - minIx + 1;
        for (let iz = minIz; iz <= maxIz; iz += 1) {
          for (let ix = minIx; ix <= maxIx; ix += 1) {
            const h = patch.heights[(iz - minIz) * patchCols + (ix - minIx)];
            if (h !== undefined) heights[iz * cols + ix] = h;
          }
        }
      }
    }
  }
  return heights;
}

/** Ground height on the same triangulated grid the renderer and the sim use. */
function sampleHeight(terrain: TerrainView, heights: Float32Array, x: number, z: number): number {
  const half = terrain.worldSizeMeters / 2;
  const gx = (Math.max(-half, Math.min(half, x)) + half) / terrain.cellSizeMeters;
  const gz = (Math.max(-half, Math.min(half, z)) + half) / terrain.cellSizeMeters;
  const ix = Math.min(terrain.gridCells - 1, Math.max(0, Math.floor(gx)));
  const iz = Math.min(terrain.gridCells - 1, Math.max(0, Math.floor(gz)));
  const u = gx - ix;
  const v = gz - iz;
  const cols = terrain.gridVertices;
  const ha = heights[iz * cols + ix] ?? 0;
  const hd = heights[iz * cols + ix + 1] ?? 0;
  const hb = heights[(iz + 1) * cols + ix] ?? 0;
  const hc = heights[(iz + 1) * cols + ix + 1] ?? 0;
  if (u + v <= 1) return ha + u * (hd - ha) + v * (hb - ha);
  return hc + (1 - u) * (hb - hc) + (1 - v) * (hd - hc);
}

/** Turn on which each Unit destroyed by `stepIndex` was destroyed. */
function destroyedOnTurn(history: RevealedMatchHistory, stepIndex: number): Map<string, number> {
  const result = new Map<string, number>();
  for (let i = 0; i < stepIndex; i += 1) {
    const turn = history.turns[i]!;
    for (const unit of turn.unitsAtEnd) {
      if (unit.hp <= 0 && !result.has(unit.unitId)) result.set(unit.unitId, turn.turnNumber);
    }
  }
  return result;
}

/**
 * The view the renderer draws for a Reveal Step: the finished match's player view with the
 * terrain, the friendly Units, the wrecks and the Chaff Clouds put back to that step, and the wind of that turn.
 * The player's live intel is left out, because the step model carries the intel issued then.
 * It is only ever handed to the renderer; the HUD keeps the real final view.
 */
export function projectRevealStepView(
  finalView: FactionView,
  history: RevealedMatchHistory,
  model: RevealOverlayModel,
): FactionView {
  const step = model.step;
  if (!step) return finalView;
  const heights = revealStepTerrainHeights(history, finalView.terrain, step.stepIndex);
  const terrain: TerrainView = { ...finalView.terrain, heights };
  const at = (unit: RevealStepUnit): Vec3 => ({
    x: unit.position.x,
    y: sampleHeight(terrain, heights, unit.position.x, unit.position.z),
    z: unit.position.z,
  });
  const byId = new Map(step.units.map((u) => [u.unitId, u]));
  const destroyedOn = destroyedOnTurn(history, step.stepIndex);
  // The truck glows on the step in which it Overclocked.
  const overclocked = new Set(
    step.actions.filter((a) => a.type === 'overclock').map((a) => a.unitId),
  );

  const destroyedWrecks: DestroyedWreckView[] = step.units
    .filter((u) => u.destroyed)
    .map((u) => ({
      id: u.unitId,
      side: u.side,
      unitClass: u.unitClass,
      position: at(u),
      destroyedOnTurn: destroyedOn.get(u.unitId) ?? step.turnNumber,
    }));

  return {
    ...finalView,
    wind: step.wind ?? history.turns[0]?.wind ?? finalView.wind,
    terrain,
    friendlyUnits: finalView.friendlyUnits.map((unit) => {
      const then = byId.get(unit.id);
      if (!then) return unit;
      return {
        ...unit,
        position: at(then),
        hp: then.hp,
        destroyed: then.destroyed,
        overclocked: overclocked.has(unit.id),
      };
    }),
    destroyedWrecks,
    chaffClouds: history.turns[step.stepIndex - 1]?.chaffCloudsAtEnd ?? [],
    // Clouds thin out in their last turn, so the renderer needs to know which one this is.
    turnNumber: step.turnNumber,
    intel: { deploymentZone: null, originZones: [], impactContacts: [] },
  };
}
