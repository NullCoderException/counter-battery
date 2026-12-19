import {
  type CounterBatteryLockLevel,
  type DeploymentZoneIntel,
  type DifficultyPreset,
  type FactionSide,
  type IntelId,
  type JsonObject,
  type JsonValue,
  type MatchSnapshot,
  type QualitativeHitBand,
  type TerrainArchetype,
  type UnitClass,
  type UnitId,
  type Vec2,
  type Vec3,
  type WindVector,
} from '../contracts/sim';
import { createEmptyAiMemory, type AiEmptyProbe, type AiEpistemicMemory } from './ai-commander';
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
  remainingBudgetMeters: number;
  reloadCooldownTurns: number;
  isPinned: boolean;
  fireActionSpent: boolean;
  counterBatteryLockLevel: CounterBatteryLockLevel;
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
  readonly difficulty: DifficultyPreset;
  readonly archetype: TerrainArchetype;
  readonly prng: Prng;
  turnNumber: number;
  activeSide: FactionSide;
  activatedUnitId: UnitId | null;
  wind: WindVector;
  previousWind: WindVector | null;
  readonly initialHeights: Float32Array;
  readonly heights: Float32Array;
  readonly units: InternalUnit[];
  readonly deploymentZones: {
    player: DeploymentZoneIntel | null;
    ai: DeploymentZoneIntel | null;
  };
  readonly originZones: {
    player: InternalOriginZone[];
    ai: InternalOriginZone[];
  };
  readonly impactContacts: {
    player: InternalImpactContact[];
    ai: InternalImpactContact[];
  };
  readonly aiMemory: AiEpistemicMemory;
  playerShotsFired: number;
  playerHits: number;
  aiShotsFired: number;
  aiHits: number;
  cratersCarved: number;
  nextProjectileSeq: number;
  nextIntelSeq: number;
  /** Write-only match record (#64); `null` when `MatchConfig.recordHistory` is false. */
  history: InternalHistory | null;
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
    reloadCooldownTurns: unit.reloadCooldownTurns,
    isPinned: unit.isPinned,
    fireActionSpent: unit.fireActionSpent,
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
      side: item.side === 'ai' ? 'ai' : 'player',
      unitClass: item.unitClass === 'mlrs' ? 'mlrs' : 'howitzer',
      x: Number(item.x),
      z: Number(item.z),
      hp: Number(item.hp),
      remainingBudgetMeters: Number(item.remainingBudgetMeters),
      reloadCooldownTurns: Number(item.reloadCooldownTurns),
      isPinned: Boolean(item.isPinned),
      fireActionSpent: Boolean(item.fireActionSpent),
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
      unitClass: item.unitClass === 'mlrs' ? 'mlrs' : 'howitzer',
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

function serializeAiMemory(memory: AiEpistemicMemory): JsonObject {
  const lastScootDirByUnit: Record<string, JsonObject> = {};
  for (const [unitId, dir] of Object.entries(memory.lastScootDirByUnit)) {
    lastScootDirByUnit[unitId] = { x: dir.x, z: dir.z };
  }
  return {
    probedEmptySpots: memory.probedEmptySpots.map((pt) => ({
      x: pt.x,
      z: pt.z,
      ...(pt.turnNumber !== undefined ? { turnNumber: pt.turnNumber } : {}),
      ...(pt.clearRadiusMeters !== undefined ? { clearRadiusMeters: pt.clearRadiusMeters } : {}),
    })),
    lastScootDirByUnit,
  };
}

function readAiMemory(value: JsonValue | undefined): AiEpistemicMemory {
  if (!isJsonObject(value)) return createEmptyAiMemory();
  const probedEmptySpots: AiEmptyProbe[] = [];
  if (Array.isArray(value.probedEmptySpots)) {
    for (const item of value.probedEmptySpots) {
      if (!isJsonObject(item)) continue;
      const x = Number(item.x);
      const z = Number(item.z);
      if (Number.isFinite(x) && Number.isFinite(z)) {
        // Round and cleared radius are optional: snapshots from before issue #75 lack them.
        const turnNumber = Number(item.turnNumber);
        const clearRadiusMeters = Number(item.clearRadiusMeters);
        probedEmptySpots.push({
          x,
          z,
          ...(item.turnNumber !== undefined && Number.isFinite(turnNumber) ? { turnNumber } : {}),
          ...(item.clearRadiusMeters !== undefined && Number.isFinite(clearRadiusMeters)
            ? { clearRadiusMeters }
            : {}),
        });
      }
    }
  }
  const lastScootDirByUnit: Record<UnitId, Vec2> = {};
  if (isJsonObject(value.lastScootDirByUnit)) {
    for (const [unitId, dirVal] of Object.entries(value.lastScootDirByUnit)) {
      if (!isJsonObject(dirVal)) continue;
      const x = Number(dirVal.x);
      const z = Number(dirVal.z);
      if (Number.isFinite(x) && Number.isFinite(z)) {
        lastScootDirByUnit[unitId] = { x, z };
      }
    }
  }
  return { probedEmptySpots, lastScootDirByUnit };
}

export function serializeMatchState(state: InternalMatchState): MatchSnapshot {
  return {
    version: 1,
    seed: state.seed,
    difficulty: state.difficulty,
    archetype: state.archetype,
    prngState: state.prng.getState(),
    state: {
      turnNumber: state.turnNumber,
      activeSide: state.activeSide,
      activatedUnitId: state.activatedUnitId,
      wind: serializeWind(state.wind),
      previousWind: state.previousWind ? serializeWind(state.previousWind) : null,
      initialHeights: Array.from(state.initialHeights),
      heights: Array.from(state.heights),
      units: state.units.map(serializeUnit),
      deploymentZones: {
        player: serializeDeploymentZone(state.deploymentZones.player),
        ai: serializeDeploymentZone(state.deploymentZones.ai),
      },
      originZones: {
        player: state.originZones.player.map(serializeOriginZone),
        ai: state.originZones.ai.map(serializeOriginZone),
      },
      impactContacts: {
        player: state.impactContacts.player.map(serializeImpactContact),
        ai: state.impactContacts.ai.map(serializeImpactContact),
      },
      aiMemory: serializeAiMemory(state.aiMemory),
      playerShotsFired: state.playerShotsFired,
      playerHits: state.playerHits,
      aiShotsFired: state.aiShotsFired,
      aiHits: state.aiHits,
      cratersCarved: state.cratersCarved,
      nextProjectileSeq: state.nextProjectileSeq,
      nextIntelSeq: state.nextIntelSeq,
      ...(state.history ? { history: serializeHistory(state.history) } : {}),
    },
  };
}

export function deserializeMatchState(snapshot: MatchSnapshot): InternalMatchState {
  const expectedVertices = GRID_VERTICES * GRID_VERTICES;
  const raw = snapshot.state;
  const initialHeights = readNumberArray(raw.initialHeights, expectedVertices);
  const heights = readNumberArray(raw.heights, expectedVertices);
  const units = readUnits(raw.units);
  const previousWind = raw.previousWind ? readWind(raw.previousWind) : null;
  const rawZones = isJsonObject(raw.deploymentZones) ? raw.deploymentZones : null;
  const rawOriginZones = isJsonObject(raw.originZones) ? raw.originZones : null;
  const rawContacts = isJsonObject(raw.impactContacts) ? raw.impactContacts : null;

  return {
    seed: snapshot.seed,
    difficulty: snapshot.difficulty,
    archetype: snapshot.archetype,
    prng: restorePrng(snapshot.prngState),
    turnNumber: typeof raw.turnNumber === 'number' ? raw.turnNumber : 1,
    activeSide: raw.activeSide === 'ai' ? 'ai' : 'player',
    activatedUnitId: typeof raw.activatedUnitId === 'string' ? raw.activatedUnitId : null,
    wind: readWind(raw.wind),
    previousWind,
    initialHeights,
    heights,
    units,
    deploymentZones: {
      player: rawZones ? readDeploymentZone(rawZones.player) : null,
      ai: rawZones ? readDeploymentZone(rawZones.ai) : null,
    },
    originZones: {
      player: rawOriginZones ? readOriginZones(rawOriginZones.player) : [],
      ai: rawOriginZones ? readOriginZones(rawOriginZones.ai) : [],
    },
    impactContacts: {
      player: rawContacts ? readImpactContacts(rawContacts.player) : [],
      ai: rawContacts ? readImpactContacts(rawContacts.ai) : [],
    },
    aiMemory: readAiMemory(raw.aiMemory),
    playerShotsFired: typeof raw.playerShotsFired === 'number' ? raw.playerShotsFired : 0,
    playerHits: typeof raw.playerHits === 'number' ? raw.playerHits : 0,
    aiShotsFired: typeof raw.aiShotsFired === 'number' ? raw.aiShotsFired : 0,
    aiHits: typeof raw.aiHits === 'number' ? raw.aiHits : 0,
    cratersCarved: typeof raw.cratersCarved === 'number' ? raw.cratersCarved : 0,
    nextProjectileSeq: typeof raw.nextProjectileSeq === 'number' ? raw.nextProjectileSeq : 1,
    nextIntelSeq: typeof raw.nextIntelSeq === 'number' ? raw.nextIntelSeq : 1,
    history: deserializeHistory(raw.history, units),
  };
}
