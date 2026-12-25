import {
  ORDNANCE_SPECS,
  UNIT_PROFILES,
  fireActionPipCost,
  type AimSolution,
  type ChaffCloudView,
  type CommandPipCost,
  type CraterPatch,
  type FactionSide,
  type ImpactContactIntel,
  type JsonObject,
  type JsonValue,
  type MatchOutcome,
  type OrdnanceType,
  type OriginZoneIntel,
  type RevealedAction,
  type RevealedFireAction,
  type RevealedMatchHistory,
  type RevealedProjectile,
  type RevealedTurnRecord,
  type RevealedUnitState,
  type UnitClass,
  type Vec2,
  type Vec3,
  type WindVector,
} from '../contracts/sim';
import type { InternalMatchState, InternalUnit } from './snapshot';

/**
 * Match history recorder (issue #64).
 *
 * The engine appends to this as turns resolve. It is write-only during play: nothing in `src/sim`
 * reads it back except `revealHistory` (gated on a decided match by the engine) and the snapshot
 * serializer. Recording never touches the PRNG or any state the simulation reads, so outcomes are
 * identical with and without it.
 */
interface MutableIntelIssued {
  originZones: OriginZoneIntel[];
  impactContacts: ImpactContactIntel[];
}

interface MutableFireAction extends Omit<RevealedFireAction, 'projectiles'> {
  projectiles: RevealedProjectile[];
}

interface MutableTurnRecord {
  turnNumber: number;
  side: FactionSide;
  wind: WindVector;
  actions: (RevealedAction | MutableFireAction)[];
  commandPipsSpent: number;
  intelIssued: Record<FactionSide, MutableIntelIssued>;
  radarLost: FactionSide[];
  unitsAtEnd: RevealedUnitState[];
  chaffCloudsAtEnd: ChaffCloudView[];
}

export interface InternalHistory {
  initialUnits: RevealedUnitState[];
  turns: MutableTurnRecord[];
}

function captureUnits(units: readonly InternalUnit[]): RevealedUnitState[] {
  return units.map((u) => ({
    unitId: u.id,
    side: u.side,
    unitClass: u.unitClass,
    position: { x: u.x, z: u.z },
    hp: u.hp,
  }));
}

export function createHistory(units: readonly InternalUnit[]): InternalHistory {
  return { initialUnits: captureUnits(units), turns: [] };
}

/** The open record for the side whose turn it is, created on first use. */
function currentTurn(state: InternalMatchState, history: InternalHistory): MutableTurnRecord {
  const last = history.turns[history.turns.length - 1];
  if (last && last.turnNumber === state.turnNumber && last.side === state.activeSide) {
    return last;
  }
  const record: MutableTurnRecord = {
    turnNumber: state.turnNumber,
    side: state.activeSide,
    wind: { ...state.wind },
    actions: [],
    commandPipsSpent: 0,
    intelIssued: {
      north: { originZones: [], impactContacts: [] },
      south: { originZones: [], impactContacts: [] },
    },
    radarLost: [],
    unitsAtEnd: [],
    chaffCloudsAtEnd: [],
  };
  history.turns.push(record);
  return record;
}

/**
 * Stamps every Unit's current true state, and the Chaff Clouds in the air, onto the active side's
 * turn record. Call after each resolved action and before the turn hands over, so the record is
 * correct even when the match is decided mid-turn.
 */
export function recordTurnUnits(state: InternalMatchState): void {
  if (!state.history) return;
  const turn = currentTurn(state, state.history);
  turn.unitsAtEnd = captureUnits(state.units);
  // Clouds never change once they hang, so sharing them with the live state is safe.
  turn.chaffCloudsAtEnd = [...state.chaffClouds];
}

export function recordScoot(
  state: InternalMatchState,
  unit: InternalUnit,
  waypoints: readonly Vec3[],
  costMeters: number,
  commandPipCost: CommandPipCost,
): void {
  if (!state.history) return;
  const turn = currentTurn(state, state.history);
  turn.actions.push({
    type: 'scoot',
    unitId: unit.id,
    side: unit.side,
    waypoints: waypoints.map((w) => ({ x: w.x, y: w.y, z: w.z })),
    costMeters,
    commandPipCost,
  });
  turn.commandPipsSpent += commandPipCost;
}

/** A Manual Reload: one Command Pip. */
export function recordReload(state: InternalMatchState, unit: InternalUnit): void {
  if (!state.history) return;
  const turn = currentTurn(state, state.history);
  turn.actions.push({
    type: 'reload',
    unitId: unit.id,
    side: unit.side,
    unitClass: unit.unitClass,
  });
  turn.commandPipsSpent += 1;
}

/** A High-Gain Overclock: one Command Pip. */
export function recordOverclock(state: InternalMatchState, truck: InternalUnit): void {
  if (!state.history) return;
  const turn = currentTurn(state, state.history);
  turn.actions.push({
    type: 'overclock',
    unitId: truck.id,
    side: truck.side,
    unitClass: truck.unitClass,
    position: { x: truck.x, z: truck.z },
  });
  turn.commandPipsSpent += 1;
}

/** `side` lost its last Radar Truck and is on Acoustic Fallback from here on. */
export function recordRadarLost(state: InternalMatchState, side: FactionSide): void {
  if (!state.history) return;
  currentTurn(state, state.history).radarLost.push(side);
}

/**
 * Opens a Fire Action record with the Command Pips it spent; the returned function appends each resolved
 * projectile.
 */
export function recordFireAction(
  state: InternalMatchState,
  unit: InternalUnit,
  ordnanceType: OrdnanceType,
  aim: AimSolution,
  launchPoint: Vec3,
): ((projectile: RevealedProjectile) => void) | null {
  if (!state.history) return null;
  const action: MutableFireAction = {
    type: 'fire',
    unitId: unit.id,
    side: unit.side,
    unitClass: unit.unitClass,
    ordnanceType,
    aim: { azimuthDeg: aim.azimuthDeg, elevationDeg: aim.elevationDeg, powerPct: aim.powerPct },
    launchPoint: { ...launchPoint },
    projectiles: [],
  };
  const turn = currentTurn(state, state.history);
  turn.actions.push(action);
  turn.commandPipsSpent += fireActionPipCost(unit.unitClass, ordnanceType);
  return (projectile) => {
    action.projectiles.push(projectile);
  };
}

export function recordIssuedOriginZone(
  state: InternalMatchState,
  observerSide: FactionSide,
  intel: OriginZoneIntel,
): void {
  if (!state.history) return;
  currentTurn(state, state.history).intelIssued[observerSide].originZones.push(intel);
}

export function recordIssuedImpactContact(
  state: InternalMatchState,
  observerSide: FactionSide,
  intel: ImpactContactIntel,
): void {
  if (!state.history) return;
  currentTurn(state, state.history).intelIssued[observerSide].impactContacts.push(intel);
}

// ---------------------------------------------------------------------------------------------
// Snapshot round-trip. The history is plain data apart from `CraterPatch.heights`.
// ---------------------------------------------------------------------------------------------

function toJson(value: unknown): JsonValue {
  if (value instanceof Float32Array) return Array.from(value);
  if (Array.isArray(value)) return value.map(toJson);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, JsonValue> = {};
    for (const [key, v] of Object.entries(value)) {
      out[key] = toJson(v);
    }
    return out;
  }
  return value as JsonValue;
}

export function serializeHistory(history: InternalHistory): JsonObject {
  return toJson(history) as JsonObject;
}

/** Thrown internally when a stored history does not have the expected shape. */
class MalformedHistory extends Error {}

function obj(value: JsonValue | undefined): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new MalformedHistory();
  }
  return value as JsonObject;
}

function arr(value: JsonValue | undefined): readonly JsonValue[] {
  if (!Array.isArray(value)) throw new MalformedHistory();
  return value as readonly JsonValue[];
}

function num(value: JsonValue | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new MalformedHistory();
  return value;
}

function str(value: JsonValue | undefined): string {
  if (typeof value !== 'string') throw new MalformedHistory();
  return value;
}

function bool(value: JsonValue | undefined): boolean {
  if (typeof value !== 'boolean') throw new MalformedHistory();
  return value;
}

function oneOf<T extends string>(value: JsonValue | undefined, allowed: readonly T[]): T {
  const s = str(value);
  if (!(allowed as readonly string[]).includes(s)) throw new MalformedHistory();
  return s as T;
}

const SIDES = ['north', 'south'] as const;
const UNIT_CLASSES = Object.keys(UNIT_PROFILES) as readonly UnitClass[];
const ORDNANCE_TYPES = Object.keys(ORDNANCE_SPECS) as readonly OrdnanceType[];

function vec2(value: JsonValue | undefined): Vec2 {
  const o = obj(value);
  return { x: num(o.x), z: num(o.z) };
}

function vec3(value: JsonValue | undefined): Vec3 {
  const o = obj(value);
  return { x: num(o.x), y: num(o.y), z: num(o.z) };
}

function readUnitState(value: JsonValue): RevealedUnitState {
  const o = obj(value);
  return {
    unitId: str(o.unitId),
    side: oneOf(o.side, SIDES),
    unitClass: oneOf(o.unitClass, UNIT_CLASSES),
    position: vec2(o.position),
    hp: num(o.hp),
  };
}

function readCraterPatch(value: JsonValue | undefined): CraterPatch | null {
  if (value === null || value === undefined) return null;
  const o = obj(value);
  const rect = obj(o.dirtyRect);
  return {
    dirtyRect: {
      minIx: num(rect.minIx),
      maxIx: num(rect.maxIx),
      minIz: num(rect.minIz),
      maxIz: num(rect.maxIz),
    },
    heights: Float32Array.from(arr(o.heights).map(num)),
    center: vec3(o.center),
    bowlRadiusMeters: num(o.bowlRadiusMeters),
  };
}

function readProjectile(value: JsonValue): RevealedProjectile {
  const o = obj(value);
  return {
    projectileId: str(o.projectileId),
    origin: vec3(o.origin),
    initialVelocity: vec3(o.initialVelocity),
    windAccel: vec2(o.windAccel),
    launchTimeSec: num(o.launchTimeSec),
    impactTimeSec: num(o.impactTimeSec),
    impactPosition: vec3(o.impactPosition),
    outOfBounds: bool(o.outOfBounds),
    craterPatch: readCraterPatch(o.craterPatch),
  };
}

function readAction(value: JsonValue): RevealedAction | MutableFireAction {
  const o = obj(value);
  if (o.type === 'scoot') {
    return {
      type: 'scoot',
      unitId: str(o.unitId),
      side: oneOf(o.side, SIDES),
      waypoints: arr(o.waypoints).map(vec3),
      costMeters: num(o.costMeters),
      commandPipCost: num(o.commandPipCost) === 1 ? 1 : 0,
    };
  }
  if (o.type === 'reload') {
    return {
      type: 'reload',
      unitId: str(o.unitId),
      side: oneOf(o.side, SIDES),
      unitClass: oneOf(o.unitClass, UNIT_CLASSES),
    };
  }
  if (o.type === 'overclock') {
    return {
      type: 'overclock',
      unitId: str(o.unitId),
      side: oneOf(o.side, SIDES),
      unitClass: oneOf(o.unitClass, UNIT_CLASSES),
      position: vec2(o.position),
    };
  }
  if (o.type !== 'fire') throw new MalformedHistory();
  const aim = obj(o.aim);
  return {
    type: 'fire',
    unitId: str(o.unitId),
    side: oneOf(o.side, SIDES),
    unitClass: oneOf(o.unitClass, UNIT_CLASSES),
    ordnanceType: oneOf(o.ordnanceType, ORDNANCE_TYPES),
    aim: {
      azimuthDeg: num(aim.azimuthDeg),
      elevationDeg: num(aim.elevationDeg),
      powerPct: num(aim.powerPct),
    },
    launchPoint: vec3(o.launchPoint),
    projectiles: arr(o.projectiles).map(readProjectile),
  };
}

function readOriginZone(value: JsonValue): OriginZoneIntel {
  const o = obj(value);
  const lockLevel = num(o.lockLevel);
  if (lockLevel !== 1 && lockLevel !== 2 && lockLevel !== 3) throw new MalformedHistory();
  return {
    id: str(o.id),
    sourceUnitId: str(o.sourceUnitId),
    unitClass: oneOf(o.unitClass, UNIT_CLASSES),
    center: vec2(o.center),
    radiusMeters: num(o.radiusMeters),
    lockLevel,
    ageTurns: num(o.ageTurns),
    freshness: str(o.freshness) as OriginZoneIntel['freshness'],
    createdOnTurn: num(o.createdOnTurn),
  };
}

function readImpactContact(value: JsonValue): ImpactContactIntel {
  const o = obj(value);
  return {
    id: str(o.id),
    position: vec3(o.position),
    hitBand: str(o.hitBand) as ImpactContactIntel['hitBand'],
    ageTurns: num(o.ageTurns),
    freshness: str(o.freshness) as ImpactContactIntel['freshness'],
    createdOnTurn: num(o.createdOnTurn),
  };
}

function readChaffCloud(value: JsonValue): ChaffCloudView {
  const o = obj(value);
  return {
    id: str(o.id),
    side: oneOf(o.side, SIDES),
    center: vec3(o.center),
    radiusMeters: num(o.radiusMeters),
    createdOnTurn: num(o.createdOnTurn),
    lastTurn: num(o.lastTurn),
  };
}

function readIntelIssued(value: JsonValue | undefined): MutableIntelIssued {
  const o = obj(value);
  return {
    originZones: arr(o.originZones).map(readOriginZone),
    impactContacts: arr(o.impactContacts).map(readImpactContact),
  };
}

function readTurn(value: JsonValue): MutableTurnRecord {
  const o = obj(value);
  const wind = obj(o.wind);
  const intel = obj(o.intelIssued);
  return {
    turnNumber: num(o.turnNumber),
    side: oneOf(o.side, SIDES),
    wind: {
      x: num(wind.x),
      z: num(wind.z),
      speed: num(wind.speed),
      headingDeg: num(wind.headingDeg),
    },
    actions: arr(o.actions).map(readAction),
    commandPipsSpent: num(o.commandPipsSpent),
    intelIssued: { north: readIntelIssued(intel.north), south: readIntelIssued(intel.south) },
    radarLost: arr(o.radarLost).map((side) => oneOf(side, SIDES)),
    unitsAtEnd: arr(o.unitsAtEnd).map(readUnitState),
    chaffCloudsAtEnd: arr(o.chaffCloudsAtEnd).map(readChaffCloud),
  };
}

/**
 * Restores a stored history. A snapshot written before history existed, or one whose history is
 * malformed, starts a fresh record from the restored Unit states instead of failing the restore.
 */
export function deserializeHistory(
  value: JsonValue | undefined,
  units: readonly InternalUnit[],
): InternalHistory {
  if (value === undefined || value === null) return createHistory(units);
  try {
    const o = obj(value);
    return {
      initialUnits: arr(o.initialUnits).map(readUnitState),
      turns: arr(o.turns).map(readTurn),
    };
  } catch (error) {
    if (error instanceof MalformedHistory) return createHistory(units);
    throw error;
  }
}

/**
 * Builds the public history. The copy goes through the snapshot codec so the caller can never
 * hold a reference into live engine state. Only the engine calls this, and only once the match
 * is decided.
 */
export function revealHistory(
  history: InternalHistory,
  outcome: MatchOutcome,
): RevealedMatchHistory {
  const copy = deserializeHistory(serializeHistory(history), []);
  const turns: readonly RevealedTurnRecord[] = copy.turns;
  return { initialUnits: copy.initialUnits, turns, outcome };
}
