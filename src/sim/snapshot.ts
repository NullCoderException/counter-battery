import {
  ORDNANCE_SPECS,
  type ChaffCloudView,
  type CounterBatteryLockLevel,
  type CraterPatch,
  type DeploymentZoneIntel,
  type FactionSide,
  type FriendlyDamageReport,
  type IntelId,
  type JsonObject,
  type JsonValue,
  type MatchOutcome,
  type MatchSnapshot,
  type OrdnanceType,
  type OriginZonePlottedEvent,
  type QualitativeHitBand,
  type ResolutionTimeline,
  type SideSummaryStats,
  type TerrainArchetype,
  type TimelineEvent,
  type UnitClass,
  type UnitId,
  type Vec2,
  type Vec3,
  type WindVector,
} from '../contracts/sim';
import { isUnitClass } from './battery';
import { deserializeHistory, serializeHistory, type InternalHistory } from './history';
import { restorePrng, type Prng } from './prng';
import { GRID_VERTICES } from './terrain';

export interface InternalUnit {
  readonly id: UnitId;
  readonly side: FactionSide;
  readonly unitClass: UnitClass;
  x: number;
  z: number;
  hp: number;
  /** Movement Budget bought with a Command Pip this turn and not yet driven. */
  remainingBudgetMeters: number;
  /** Rack empty: needs a Manual Reload before the next Fire Action. */
  needsReload: boolean;
  isPinned: boolean;
  /** Fired this turn. */
  fireActionSpent: boolean;
  /** Chaff rounds left for the rest of the match. */
  remainingChaffRounds: number;
  /** Radar Truck in High-Gain Mode, until its side's next turn starts. */
  overclocked: boolean;
  counterBatteryLockLevel: CounterBatteryLockLevel;
  /** Where it last fired, or a Radar Truck last Overclocked. */
  lastFiredPosition: Vec2 | null;
  destroyedOnTurn: number | null;
}

export interface InternalImpactContact {
  readonly id: IntelId;
  readonly position: Vec3;
  readonly hitBand: QualitativeHitBand;
  readonly createdOnTurn: number;
  ageTurns: number;
  /** Internal-only: surviving opposing unit IDs damaged by this blast; never projected to FactionView. */
  readonly affectedUnitIds: readonly UnitId[];
}

export interface InternalOriginZone {
  readonly id: IntelId;
  readonly sourceUnitId: UnitId;
  readonly unitClass: UnitClass;
  readonly center: Vec2;
  readonly radiusMeters: number;
  readonly lockLevel: CounterBatteryLockLevel;
  readonly createdOnTurn: number;
  ageTurns: number;
}

export interface InternalMatchState {
  readonly seed: number;
  readonly startingSide: FactionSide;
  readonly archetype: TerrainArchetype;
  readonly prng: Prng;
  turnNumber: number;
  activeSide: FactionSide;
  /** Unspent Command Pips of `activeSide`. */
  remainingCommandPips: number;
  wind: WindVector;
  previousWind: WindVector | null;
  readonly initialHeights: Float32Array;
  readonly heights: Float32Array;
  readonly units: InternalUnit[];
  readonly deploymentZones: Record<FactionSide, DeploymentZoneIntel | null>;
  readonly originZones: Record<FactionSide, InternalOriginZone[]>;
  readonly impactContacts: Record<FactionSide, InternalImpactContact[]>;
  readonly shotsFired: Record<FactionSide, number>;
  readonly hits: Record<FactionSide, number>;
  cratersCarved: number;
  /** Chaff Clouds in the air, of both sides. */
  readonly chaffClouds: ChaffCloudView[];
  nextProjectileSeq: number;
  nextIntelSeq: number;
  /**
   * Unfinished opposing-view masked fire recap accumulated during the active turn (ADR-0005):
   * every Fire Action of the turn so far, one after the other. Persisted in `MatchSnapshot` so a
   * mid-turn snapshot/restore never drops a fired salvo.
   */
  pendingIncomingFireTimeline: ResolutionTimeline | null;
  /** EM Origin Zone the active side gave away by Overclocking this turn, announced in that recap. */
  pendingEmOriginZone: OriginZonePlottedEvent | null;
  /**
   * Finalized opposing-view recap for the most recently concluded turn (via `end_turn` or a
   * match-ending `fire`). Returned by `getIncomingTimeline(viewerSide)` iff `viewerSide` matches.
   */
  lastIncomingTimeline: ResolutionTimeline | null;
  /** Write-only match record (#64); `null` when `MatchConfig.recordHistory` is false. */
  history: InternalHistory | null;
}

/**
 * Version 3 (ADR-0006) replaced Single-Unit Activation and Reload Cooldown with the side's
 * remaining Command Pips and each Unit's rack state. Version 4 (ADR-0007) added the Radar Truck,
 * its Overclock and the EM Origin Zone. Version 5 (issue #107) added Chaff rounds and Chaff Clouds.
 * Older snapshots cannot be restored.
 */
const SNAPSHOT_VERSION = 5;

function readCount(value: JsonValue | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

export const ZERO_WIND: WindVector = { x: 0, z: 0, speed: 0, headingDeg: 0 };

function serializeWind(wind: WindVector): JsonObject {
  return {
    x: wind.x,
    z: wind.z,
    speed: wind.speed,
    headingDeg: wind.headingDeg,
  };
}

function serializeUnit(unit: InternalUnit): JsonObject {
  return {
    id: unit.id,
    side: unit.side,
    unitClass: unit.unitClass,
    x: unit.x,
    z: unit.z,
    hp: unit.hp,
    remainingBudgetMeters: unit.remainingBudgetMeters,
    needsReload: unit.needsReload,
    isPinned: unit.isPinned,
    fireActionSpent: unit.fireActionSpent,
    remainingChaffRounds: unit.remainingChaffRounds,
    overclocked: unit.overclocked,
    counterBatteryLockLevel: unit.counterBatteryLockLevel,
    lastFiredPosition: unit.lastFiredPosition
      ? { x: unit.lastFiredPosition.x, z: unit.lastFiredPosition.z }
      : null,
    destroyedOnTurn: unit.destroyedOnTurn,
  };
}

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readSide(value: JsonValue | undefined, fallback: FactionSide = 'north'): FactionSide {
  if (value === 'south') return 'south';
  if (value === 'north') return 'north';
  return fallback;
}

/** Throws on a class these rules do not know: guessing one would silently change the Battery. */
function readUnitClass(value: JsonValue | undefined): UnitClass {
  if (!isUnitClass(value)) throw new Error(`Unknown Unit class in snapshot: ${String(value)}.`);
  return value;
}

function readOrdnanceType(value: JsonValue | undefined): OrdnanceType {
  if (typeof value !== 'string' || !Object.hasOwn(ORDNANCE_SPECS, value)) {
    throw new Error(`Unknown ordnance type in snapshot: ${String(value)}.`);
  }
  return value as OrdnanceType;
}

function readNumberArray(value: JsonValue | undefined, expectedLength: number): Float32Array {
  if (!Array.isArray(value) || value.length !== expectedLength) {
    throw new Error(`Invalid snapshot heightmap length (expected ${expectedLength}).`);
  }
  const out = new Float32Array(expectedLength);
  for (let i = 0; i < expectedLength; i += 1) {
    const item = value[i];
    if (typeof item !== 'number' || !Number.isFinite(item)) {
      throw new Error(`Invalid heightmap entry at index ${i}.`);
    }
    out[i] = item;
  }
  return out;
}

function readWind(value: JsonValue | undefined): WindVector {
  if (!isJsonObject(value)) return { ...ZERO_WIND };
  const x = typeof value.x === 'number' ? value.x : 0;
  const z = typeof value.z === 'number' ? value.z : 0;
  const speed = typeof value.speed === 'number' ? value.speed : 0;
  const headingDeg = typeof value.headingDeg === 'number' ? value.headingDeg : 0;
  return { x, z, speed, headingDeg };
}

function readUnits(value: JsonValue | undefined): InternalUnit[] {
  if (!Array.isArray(value)) {
    throw new Error('Invalid snapshot units array.');
  }
  return value.map((item) => {
    if (!isJsonObject(item)) {
      throw new Error('Invalid snapshot unit entry.');
    }
    const lastFired = isJsonObject(item.lastFiredPosition)
      ? {
          x: Number(item.lastFiredPosition.x),
          z: Number(item.lastFiredPosition.z),
        }
      : null;
    const lockRaw = Number(item.counterBatteryLockLevel);
    const counterBatteryLockLevel: CounterBatteryLockLevel =
      lockRaw === 2 ? 2 : lockRaw === 3 ? 3 : 1;
    return {
      id: String(item.id),
      side: readSide(item.side),
      unitClass: readUnitClass(item.unitClass),
      x: Number(item.x),
      z: Number(item.z),
      hp: Number(item.hp),
      remainingBudgetMeters: Number(item.remainingBudgetMeters),
      needsReload: Boolean(item.needsReload),
      isPinned: Boolean(item.isPinned),
      fireActionSpent: Boolean(item.fireActionSpent),
      remainingChaffRounds: readCount(item.remainingChaffRounds),
      overclocked: Boolean(item.overclocked),
      counterBatteryLockLevel,
      lastFiredPosition: lastFired,
      destroyedOnTurn:
        typeof item.destroyedOnTurn === 'number' && Number.isFinite(item.destroyedOnTurn)
          ? item.destroyedOnTurn
          : null,
    };
  });
}

function serializeDeploymentZone(zone: DeploymentZoneIntel | null): JsonObject | null {
  if (!zone) return null;
  return {
    id: zone.id,
    center: { x: zone.center.x, z: zone.center.z },
    radiusMeters: zone.radiusMeters,
    createdOnTurn: zone.createdOnTurn,
  };
}

function readDeploymentZone(value: JsonValue | undefined): DeploymentZoneIntel | null {
  if (!isJsonObject(value)) return null;
  if (!isJsonObject(value.center)) return null;
  return {
    id: String(value.id),
    center: {
      x: Number(value.center.x),
      z: Number(value.center.z),
    },
    radiusMeters: Number(value.radiusMeters),
    createdOnTurn: Number(value.createdOnTurn),
  };
}

function serializeImpactContact(contact: InternalImpactContact): JsonObject {
  return {
    id: contact.id,
    position: {
      x: contact.position.x,
      y: contact.position.y,
      z: contact.position.z,
    },
    hitBand: contact.hitBand,
    createdOnTurn: contact.createdOnTurn,
    ageTurns: contact.ageTurns,
    affectedUnitIds: [...contact.affectedUnitIds],
  };
}

function readImpactContacts(value: JsonValue | undefined): InternalImpactContact[] {
  if (!Array.isArray(value)) return [];
  const out: InternalImpactContact[] = [];
  for (const item of value) {
    if (!isJsonObject(item) || !isJsonObject(item.position)) continue;
    const hitBand: QualitativeHitBand =
      item.hitBand === 'direct' ? 'direct' : item.hitBand === 'heavy' ? 'heavy' : 'light';
    const affectedUnitIds = Array.isArray(item.affectedUnitIds)
      ? item.affectedUnitIds.filter((id): id is string => typeof id === 'string')
      : [];
    out.push({
      id: String(item.id),
      position: {
        x: Number(item.position.x),
        y: Number(item.position.y),
        z: Number(item.position.z),
      },
      hitBand,
      createdOnTurn: Number(item.createdOnTurn),
      ageTurns: Number(item.ageTurns),
      affectedUnitIds,
    });
  }
  return out;
}

function serializeOriginZone(zone: InternalOriginZone): JsonObject {
  return {
    id: zone.id,
    sourceUnitId: zone.sourceUnitId,
    unitClass: zone.unitClass,
    center: { x: zone.center.x, z: zone.center.z },
    radiusMeters: zone.radiusMeters,
    lockLevel: zone.lockLevel,
    createdOnTurn: zone.createdOnTurn,
    ageTurns: zone.ageTurns,
  };
}

function readOriginZones(value: JsonValue | undefined): InternalOriginZone[] {
  if (!Array.isArray(value)) return [];
  const out: InternalOriginZone[] = [];
  for (const item of value) {
    if (!isJsonObject(item) || !isJsonObject(item.center)) continue;
    const lockRaw = Number(item.lockLevel);
    const lockLevel: CounterBatteryLockLevel = lockRaw === 2 ? 2 : lockRaw === 3 ? 3 : 1;
    out.push({
      id: String(item.id),
      sourceUnitId: String(item.sourceUnitId),
      unitClass: readUnitClass(item.unitClass),
      center: {
        x: Number(item.center.x),
        z: Number(item.center.z),
      },
      radiusMeters: Number(item.radiusMeters),
      lockLevel,
      createdOnTurn: Number(item.createdOnTurn),
      ageTurns: Number(item.ageTurns),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// ResolutionTimeline Serialization & Defensive Cloning (ADR-0005)
// ---------------------------------------------------------------------------

function toJsonValue(value: unknown): JsonValue {
  if (value instanceof Float32Array) return Array.from(value);
  if (Array.isArray(value)) return value.map(toJsonValue);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, JsonValue> = {};
    for (const [key, v] of Object.entries(value)) {
      out[key] = toJsonValue(v);
    }
    return out;
  }
  return value as JsonValue;
}

function serializeTimeline(timeline: ResolutionTimeline | null): JsonObject | null {
  if (!timeline) return null;
  return toJsonValue(timeline) as JsonObject;
}

function readVec2(value: JsonValue | undefined): Vec2 {
  if (!isJsonObject(value)) return { x: 0, z: 0 };
  return { x: Number(value.x), z: Number(value.z) };
}

function readVec3(value: JsonValue | undefined): Vec3 {
  if (!isJsonObject(value)) return { x: 0, y: 0, z: 0 };
  return { x: Number(value.x), y: Number(value.y), z: Number(value.z) };
}

function readCraterPatch(value: JsonValue | undefined): CraterPatch | null {
  if (!isJsonObject(value) || !isJsonObject(value.dirtyRect) || !Array.isArray(value.heights)) {
    return null;
  }
  return {
    dirtyRect: {
      minIx: Number(value.dirtyRect.minIx),
      maxIx: Number(value.dirtyRect.maxIx),
      minIz: Number(value.dirtyRect.minIz),
      maxIz: Number(value.dirtyRect.maxIz),
    },
    heights: Float32Array.from(value.heights.map((h) => Number(h))),
    center: readVec3(value.center),
    bowlRadiusMeters: Number(value.bowlRadiusMeters),
  };
}

function readChaffCloud(value: JsonObject): ChaffCloudView {
  return {
    id: String(value.id),
    side: readSide(value.side),
    center: readVec3(value.center),
    radiusMeters: Number(value.radiusMeters),
    createdOnTurn: Number(value.createdOnTurn),
    lastTurn: Number(value.lastTurn),
  };
}

function readSideSummaryStats(value: JsonValue | undefined): SideSummaryStats {
  if (!isJsonObject(value)) {
    return { shotsFired: 0, hits: 0, survivingUnits: [] };
  }
  const survivingUnits = Array.isArray(value.survivingUnits)
    ? value.survivingUnits
        .filter((u): u is JsonObject => isJsonObject(u))
        .map((u) => ({
          id: String(u.id),
          unitClass: readUnitClass(u.unitClass),
          hp: Number(u.hp),
          maxHp: Number(u.maxHp),
        }))
    : [];
  return {
    shotsFired: Number(value.shotsFired),
    hits: Number(value.hits),
    survivingUnits,
  };
}

function readMatchOutcome(value: JsonValue | undefined): MatchOutcome {
  if (!isJsonObject(value) || !isJsonObject(value.stats)) {
    return {
      winner: null,
      stats: {
        turnsElapsed: 1,
        cratersCarved: 0,
        seed: 0,
        bySide: {
          north: { shotsFired: 0, hits: 0, survivingUnits: [] },
          south: { shotsFired: 0, hits: 0, survivingUnits: [] },
        },
      },
    };
  }
  const bySideRaw = isJsonObject(value.stats.bySide) ? value.stats.bySide : null;
  return {
    winner: value.winner === 'north' ? 'north' : value.winner === 'south' ? 'south' : null,
    stats: {
      turnsElapsed: Number(value.stats.turnsElapsed),
      cratersCarved: Number(value.stats.cratersCarved),
      seed: Number(value.stats.seed),
      bySide: {
        north: readSideSummaryStats(bySideRaw?.north),
        south: readSideSummaryStats(bySideRaw?.south),
      },
    },
  };
}

function readTimelineEvent(value: JsonValue): TimelineEvent | null {
  if (!isJsonObject(value) || typeof value.type !== 'string') return null;
  const timeSec = Number(value.timeSec);
  switch (value.type) {
    case 'turn_beat':
      return {
        type: 'turn_beat',
        timeSec,
        durationSec: Number(value.durationSec),
        side: readSide(value.side),
      };
    case 'unit_moved':
      return {
        type: 'unit_moved',
        timeSec,
        durationSec: Number(value.durationSec),
        side: readSide(value.side),
        unitId: String(value.unitId),
        waypoints: Array.isArray(value.waypoints) ? value.waypoints.map(readVec3) : [],
        costMeters: Number(value.costMeters),
        remainingBudgetMeters: Number(value.remainingBudgetMeters),
        commandPipCost: Number(value.commandPipCost) === 1 ? 1 : 0,
        lockResetCleared: Boolean(value.lockResetCleared),
      };
    case 'unit_reloaded':
      return {
        type: 'unit_reloaded',
        timeSec,
        durationSec: Number(value.durationSec),
        side: readSide(value.side),
        unitId: String(value.unitId),
      };
    case 'radar_overclocked':
      return {
        type: 'radar_overclocked',
        timeSec,
        durationSec: Number(value.durationSec),
        side: readSide(value.side),
        unitId: String(value.unitId),
      };
    case 'projectile_launched': {
      const ordnanceType: OrdnanceType = readOrdnanceType(value.ordnanceType);
      const unitClass: UnitClass = readUnitClass(value.unitClass);
      if (value.visibility === 'masked_incoming') {
        return {
          type: 'projectile_launched',
          visibility: 'masked_incoming',
          timeSec,
          projectileId: String(value.projectileId),
          shooterSide: readSide(value.shooterSide),
          unitClass,
          ordnanceType,
          entryPosition: readVec3(value.entryPosition),
          entryVelocity: readVec3(value.entryVelocity),
          windAccel: readVec2(value.windAccel),
          visibleFromTimeSec: Number(value.visibleFromTimeSec),
          impactTimeSec: Number(value.impactTimeSec),
          outOfBounds: Boolean(value.outOfBounds),
        };
      }
      return {
        type: 'projectile_launched',
        visibility: 'visible',
        timeSec,
        projectileId: String(value.projectileId),
        shooterSide: readSide(value.shooterSide),
        unitId: String(value.unitId),
        unitClass,
        ordnanceType,
        origin: readVec3(value.origin),
        initialVelocity: readVec3(value.initialVelocity),
        windAccel: readVec2(value.windAccel),
        launchTimeSec: Number(value.launchTimeSec),
        impactTimeSec: Number(value.impactTimeSec),
        outOfBounds: Boolean(value.outOfBounds),
      };
    }
    case 'projectile_impacted': {
      const ordnanceType: OrdnanceType = readOrdnanceType(value.ordnanceType);
      const friendlyDamage: FriendlyDamageReport[] = Array.isArray(value.friendlyDamage)
        ? value.friendlyDamage
            .filter((r): r is JsonObject => isJsonObject(r))
            .map((r) => ({
              unitId: String(r.unitId),
              damage: Number(r.damage),
              remainingHp: Number(r.remainingHp),
              directHit: Boolean(r.directHit),
            }))
        : [];
      return {
        type: 'projectile_impacted',
        timeSec,
        projectileId: String(value.projectileId),
        shooterSide: readSide(value.shooterSide),
        ordnanceType,
        position: readVec3(value.position),
        outOfBounds: Boolean(value.outOfBounds),
        craterPatch: readCraterPatch(value.craterPatch),
        friendlyDamage,
      };
    }
    case 'impact_contact_plotted': {
      if (!isJsonObject(value.intel)) return null;
      const intel = value.intel;
      const hitBand: QualitativeHitBand =
        intel.hitBand === 'direct' ? 'direct' : intel.hitBand === 'heavy' ? 'heavy' : 'light';
      return {
        type: 'impact_contact_plotted',
        timeSec,
        intel: {
          id: String(intel.id),
          position: readVec3(intel.position),
          hitBand,
          ageTurns: Number(intel.ageTurns),
          freshness:
            intel.freshness === 'aging'
              ? 'aging'
              : intel.freshness === 'stale'
                ? 'stale'
                : 'fresh',
          createdOnTurn: Number(intel.createdOnTurn),
        },
      };
    }
    case 'chaff_cloud_deployed':
      return isJsonObject(value.cloud)
        ? { type: 'chaff_cloud_deployed', timeSec, cloud: readChaffCloud(value.cloud) }
        : null;
    case 'unit_destroyed': {
      if (!isJsonObject(value.wreck)) return null;
      const wreck = value.wreck;
      return {
        type: 'unit_destroyed',
        timeSec,
        wreck: {
          id: String(wreck.id),
          side: readSide(wreck.side),
          unitClass: readUnitClass(wreck.unitClass),
          position: readVec3(wreck.position),
          destroyedOnTurn: Number(wreck.destroyedOnTurn),
        },
        clearedImpactContactIds: Array.isArray(value.clearedImpactContactIds)
          ? value.clearedImpactContactIds.filter((id): id is string => typeof id === 'string')
          : [],
        clearedOriginZoneId:
          typeof value.clearedOriginZoneId === 'string' ? value.clearedOriginZoneId : null,
      };
    }
    case 'origin_zone_plotted': {
      if (!isJsonObject(value.intel)) return null;
      const intel = value.intel;
      const lockRaw = Number(intel.lockLevel);
      const lockLevel: CounterBatteryLockLevel = lockRaw === 2 ? 2 : lockRaw === 3 ? 3 : 1;
      return {
        type: 'origin_zone_plotted',
        timeSec,
        intel: {
          id: String(intel.id),
          sourceUnitId: String(intel.sourceUnitId),
          unitClass: readUnitClass(intel.unitClass),
          center: readVec2(intel.center),
          radiusMeters: Number(intel.radiusMeters),
          lockLevel,
          ageTurns: Number(intel.ageTurns),
          freshness:
            intel.freshness === 'aging'
              ? 'aging'
              : intel.freshness === 'stale'
                ? 'stale'
                : 'fresh',
          createdOnTurn: Number(intel.createdOnTurn),
        },
        replacedOriginZoneId:
          typeof value.replacedOriginZoneId === 'string' ? value.replacedOriginZoneId : null,
      };
    }
    case 'deployment_zone_cleared':
      return {
        type: 'deployment_zone_cleared',
        timeSec,
        deploymentZoneId: String(value.deploymentZoneId),
      };
    case 'turn_held_fire':
      return {
        type: 'turn_held_fire',
        timeSec,
        durationSec: Number(value.durationSec),
        side: readSide(value.side),
      };
    case 'turn_ended':
      return {
        type: 'turn_ended',
        timeSec,
        endedSide: readSide(value.endedSide),
        nextSide: readSide(value.nextSide),
        nextTurnNumber: Number(value.nextTurnNumber),
        nextWind: readWind(value.nextWind),
      };
    case 'match_ended':
      return {
        type: 'match_ended',
        timeSec,
        outcome: readMatchOutcome(value.outcome),
      };
    default:
      return null;
  }
}

function readTimeline(value: JsonValue | undefined): ResolutionTimeline | null {
  if (!isJsonObject(value)) return null;
  const events: TimelineEvent[] = [];
  if (Array.isArray(value.events)) {
    for (const item of value.events) {
      const parsed = readTimelineEvent(item);
      if (parsed) events.push(parsed);
    }
  }
  return {
    viewerSide: readSide(value.viewerSide),
    durationSec: Number(value.durationSec),
    events,
  };
}

function readPendingEmOriginZone(value: JsonValue | undefined): OriginZonePlottedEvent | null {
  const event = value === undefined ? null : readTimelineEvent(value);
  return event?.type === 'origin_zone_plotted' ? event : null;
}

export function cloneResolutionTimeline(timeline: ResolutionTimeline): ResolutionTimeline {
  const serialized = serializeTimeline(timeline);
  return readTimeline(serialized ?? undefined)!;
}

export function serializeMatchState(state: InternalMatchState): MatchSnapshot {
  return {
    version: SNAPSHOT_VERSION,
    seed: state.seed,
    archetype: state.archetype,
    prngState: state.prng.getState(),
    state: {
      startingSide: state.startingSide,
      turnNumber: state.turnNumber,
      activeSide: state.activeSide,
      remainingCommandPips: state.remainingCommandPips,
      wind: serializeWind(state.wind),
      previousWind: state.previousWind ? serializeWind(state.previousWind) : null,
      initialHeights: Array.from(state.initialHeights),
      heights: Array.from(state.heights),
      units: state.units.map(serializeUnit),
      deploymentZones: {
        north: serializeDeploymentZone(state.deploymentZones.north),
        south: serializeDeploymentZone(state.deploymentZones.south),
      },
      originZones: {
        north: state.originZones.north.map(serializeOriginZone),
        south: state.originZones.south.map(serializeOriginZone),
      },
      impactContacts: {
        north: state.impactContacts.north.map(serializeImpactContact),
        south: state.impactContacts.south.map(serializeImpactContact),
      },
      shotsFired: {
        north: state.shotsFired.north,
        south: state.shotsFired.south,
      },
      hits: {
        north: state.hits.north,
        south: state.hits.south,
      },
      cratersCarved: state.cratersCarved,
      chaffClouds: toJsonValue(state.chaffClouds),
      nextProjectileSeq: state.nextProjectileSeq,
      nextIntelSeq: state.nextIntelSeq,
      pendingIncomingFireTimeline: serializeTimeline(state.pendingIncomingFireTimeline),
      pendingEmOriginZone: toJsonValue(state.pendingEmOriginZone),
      lastIncomingTimeline: serializeTimeline(state.lastIncomingTimeline),
      ...(state.history ? { history: serializeHistory(state.history) } : {}),
    },
  };
}

export function deserializeMatchState(snapshot: MatchSnapshot): InternalMatchState {
  if (snapshot.version !== SNAPSHOT_VERSION) {
    throw new Error(
      `Unsupported MatchSnapshot version: ${String((snapshot as { version?: unknown }).version)}. Expected ${SNAPSHOT_VERSION}.`,
    );
  }
  const expectedVertices = GRID_VERTICES * GRID_VERTICES;
  const raw = snapshot.state;
  const initialHeights = readNumberArray(raw.initialHeights, expectedVertices);
  const heights = readNumberArray(raw.heights, expectedVertices);
  const units = readUnits(raw.units);
  const previousWind = raw.previousWind ? readWind(raw.previousWind) : null;
  const rawZones = isJsonObject(raw.deploymentZones) ? raw.deploymentZones : null;
  const rawOriginZones = isJsonObject(raw.originZones) ? raw.originZones : null;
  const rawContacts = isJsonObject(raw.impactContacts) ? raw.impactContacts : null;
  const rawShots = isJsonObject(raw.shotsFired) ? raw.shotsFired : null;
  const rawHits = isJsonObject(raw.hits) ? raw.hits : null;
  const startingSide = readSide(raw.startingSide, 'north');

  return {
    seed: snapshot.seed,
    startingSide,
    archetype: snapshot.archetype,
    prng: restorePrng(snapshot.prngState),
    turnNumber: typeof raw.turnNumber === 'number' ? raw.turnNumber : 1,
    activeSide: readSide(raw.activeSide, startingSide),
    remainingCommandPips: readCount(raw.remainingCommandPips),
    wind: readWind(raw.wind),
    previousWind,
    initialHeights,
    heights,
    units,
    deploymentZones: {
      north: rawZones ? readDeploymentZone(rawZones.north) : null,
      south: rawZones ? readDeploymentZone(rawZones.south) : null,
    },
    originZones: {
      north: rawOriginZones ? readOriginZones(rawOriginZones.north) : [],
      south: rawOriginZones ? readOriginZones(rawOriginZones.south) : [],
    },
    impactContacts: {
      north: rawContacts ? readImpactContacts(rawContacts.north) : [],
      south: rawContacts ? readImpactContacts(rawContacts.south) : [],
    },
    shotsFired: {
      north: typeof rawShots?.north === 'number' ? rawShots.north : 0,
      south: typeof rawShots?.south === 'number' ? rawShots.south : 0,
    },
    hits: {
      north: typeof rawHits?.north === 'number' ? rawHits.north : 0,
      south: typeof rawHits?.south === 'number' ? rawHits.south : 0,
    },
    cratersCarved: typeof raw.cratersCarved === 'number' ? raw.cratersCarved : 0,
    chaffClouds: Array.isArray(raw.chaffClouds)
      ? raw.chaffClouds.filter(isJsonObject).map(readChaffCloud)
      : [],
    nextProjectileSeq: typeof raw.nextProjectileSeq === 'number' ? raw.nextProjectileSeq : 1,
    nextIntelSeq: typeof raw.nextIntelSeq === 'number' ? raw.nextIntelSeq : 1,
    pendingIncomingFireTimeline: readTimeline(raw.pendingIncomingFireTimeline),
    pendingEmOriginZone: readPendingEmOriginZone(raw.pendingEmOriginZone),
    lastIncomingTimeline: readTimeline(raw.lastIncomingTimeline),
    history: deserializeHistory(raw.history, units),
  };
}
