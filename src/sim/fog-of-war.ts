import {
  BALLISTICS_CONFIG,
  BATTERY_COMMAND_CONFIG,
  BATTLEFIELD_CONFIG,
  COUNTER_BATTERY_CONFIG,
  HIT_BAND_CONFIG,
  UNIT_PROFILES,
  isArmed,
  type FactionSide,
  type FactionView,
  type FriendlyUnitView,
  type ImpactContactIntel,
  type IntelFreshness,
  type IntelId,
  type MaskedProjectileLaunchedEvent,
  type OrdnanceType,
  type OriginZonePlottedEvent,
  type QualitativeHitBand,
  type ResolutionTimeline,
  type TimelineEvent,
  type TurnBeatEvent,
  type UnitClass,
  type UnitId,
  type UnitProfile,
  type Vec2,
  type Vec3,
} from '../contracts/sim';
import { evaluateParabola } from './ballistics';
import { cloneChaffCloud } from './chaff';
import {
  buildDestroyedWrecks,
  evaluateMatchOutcome,
  type OpposingHitInternal,
} from './combat';
import {
  ageObserverOriginZonesOnOpposingTurnEnd,
  projectOriginZone,
} from './counter-battery';
import type {
  InternalImpactContact,
  InternalMatchState,
  InternalUnit,
} from './snapshot';
import { recordIssuedImpactContact } from './history';
import { sampleHeight } from './terrain';

const HIT_BAND_RANK: Readonly<Record<QualitativeHitBand, number>> = {
  light: 1,
  heavy: 2,
  direct: 3,
};

/**
 * Horizontal clearance radius around a revealed Destroyed wreck for sweeping overlapping Impact
 * Contacts: the widest Splash radius of any weapon, since a Contact can sit that far from its Unit.
 */
const WRECK_CONTACT_CLEAR_RADIUS_METERS = Math.max(
  ...Object.values(UNIT_PROFILES)
    .filter((profile) => isArmed(profile.unitClass))
    .map((profile) => profile.splashRadiusMeters),
);

export function oppositeSide(side: FactionSide): FactionSide {
  return side === 'north' ? 'south' : 'north';
}

export function computeIntelFreshness(ageTurns: number): IntelFreshness {
  if (ageTurns <= COUNTER_BATTERY_CONFIG.intelFreshMaxAgeTurns) return 'fresh';
  if (ageTurns <= COUNTER_BATTERY_CONFIG.intelAgingMaxAgeTurns) return 'aging';
  return 'stale';
}

/**
 * Classifies a damaging hit against a Hidden opposing Unit into an ADR-0001 coarse
 * qualitative hit band (`direct`, `heavy` >= 50% max Splash, `light` < 50% max Splash).
 * Never exposes exact enemy damage numbers or remaining HP.
 */
export function classifyQualitativeHitBand(
  damage: number,
  directHit: boolean,
  profile: UnitProfile,
): QualitativeHitBand | null {
  if (damage <= 0) return null;
  if (directHit) return 'direct';
  const heavyThreshold =
    profile.splashMaxDamage * HIT_BAND_CONFIG.heavySplashFractionOfMaxSplash;
  return damage >= heavyThreshold ? 'heavy' : 'light';
}

export function pickHighestHitBand(
  a: QualitativeHitBand | null,
  b: QualitativeHitBand | null,
): QualitativeHitBand | null {
  if (a === null) return b;
  if (b === null) return a;
  return HIT_BAND_RANK[a] >= HIT_BAND_RANK[b] ? a : b;
}

/** Strips internal target metadata so `FactionView` and `ResolutionTimeline` carry zero hidden Unit IDs or hull positions. */
export function projectImpactContact(internal: InternalImpactContact): ImpactContactIntel {
  return {
    id: internal.id,
    position: {
      x: internal.position.x,
      y: internal.position.y,
      z: internal.position.z,
    },
    hitBand: internal.hitBand,
    ageTurns: internal.ageTurns,
    freshness: computeIntelFreshness(internal.ageTurns),
    createdOnTurn: internal.createdOnTurn,
  };
}

function buildFriendlyUnitView(unit: InternalUnit, heights: Float32Array): FriendlyUnitView {
  const profile = UNIT_PROFILES[unit.unitClass];
  const y = sampleHeight(heights, unit.x, unit.z);
  const scootRadius = profile.scootClearanceDistanceMeters;
  let lockResetCleared = true;
  if (unit.lastFiredPosition !== null) {
    const dx = unit.x - unit.lastFiredPosition.x;
    const dz = unit.z - unit.lastFiredPosition.z;
    lockResetCleared = Math.hypot(dx, dz) >= scootRadius - 1e-5;
  }

  return {
    id: unit.id,
    side: unit.side,
    unitClass: unit.unitClass,
    position: { x: unit.x, y, z: unit.z },
    hp: unit.hp,
    maxHp: profile.maxHp,
    destroyed: unit.hp <= 0,
    movementBudgetMeters: profile.movementBudgetMeters,
    remainingBudgetMeters: unit.remainingBudgetMeters,
    needsReload: unit.needsReload,
    isPinned: unit.isPinned,
    fireActionSpent: unit.fireActionSpent,
    remainingChaffRounds: unit.remainingChaffRounds,
    overclocked: unit.overclocked,
    counterBatteryLockLevel: unit.counterBatteryLockLevel,
    lastFiredPosition: unit.lastFiredPosition ? { ...unit.lastFiredPosition } : null,
    scootClearanceRadiusMeters: scootRadius,
    lockResetCleared,
  };
}

/**
 * Symmetric ADR-0001 Fog of War projection consumed identically by the human player
 * and the Fair AI commander. Never leaks living opposing Unit coordinates, HP,
 * Movement Budget, rack state, Chaff stock, Overclock, or Command Pips.
 */
export function projectFactionView(state: InternalMatchState, side: FactionSide): FactionView {
  const friendlyUnits = state.units
    .filter((u) => u.side === side)
    .map((u) => buildFriendlyUnitView(u, state.heights));

  const opposingUnits = state.units
    .filter((u) => u.side !== side)
    .map((u) => ({
      id: u.id,
      unitClass: u.unitClass,
      visibility: u.hp > 0 ? ('hidden' as const) : ('destroyed' as const),
    }));

  return {
    viewerSide: side,
    turnNumber: state.turnNumber,
    activeSide: state.activeSide,
    commandPipsPerTurn: BATTERY_COMMAND_CONFIG.pipsPerTurn,
    remainingCommandPips: state.activeSide === side ? state.remainingCommandPips : 0,
    archetype: state.archetype,
    seed: state.seed,
    wind: { ...state.wind },
    previousWind: state.previousWind ? { ...state.previousWind } : null,
    terrain: {
      worldSizeMeters: BATTLEFIELD_CONFIG.worldSizeMeters,
      gridCells: BATTLEFIELD_CONFIG.gridCells,
      gridVertices: BATTLEFIELD_CONFIG.gridVertices,
      cellSizeMeters: BATTLEFIELD_CONFIG.cellSizeMeters,
      playableMinCoord: BATTLEFIELD_CONFIG.playableMinCoord,
      playableMaxCoord: BATTLEFIELD_CONFIG.playableMaxCoord,
      initialHeights: new Float32Array(state.initialHeights),
      heights: new Float32Array(state.heights),
    },
    friendlyUnits,
    opposingUnits,
    destroyedWrecks: buildDestroyedWrecks(state.units, state.heights, state.turnNumber),
    intel: {
      deploymentZone: state.deploymentZones[side]
        ? {
            ...state.deploymentZones[side]!,
            center: { ...state.deploymentZones[side]!.center },
          }
        : null,
      originZones: state.originZones[side].map(projectOriginZone),
      impactContacts: state.impactContacts[side].map(projectImpactContact),
    },
    chaffClouds: state.chaffClouds.map(cloneChaffCloud),
    matchOutcome: evaluateMatchOutcome(state),
  };
}

/**
 * Records a static, blast-anchored qualitative Impact Contact for `shooterSide` when a shot
 * confirms non-lethal damage against at least one surviving Hidden opposing Unit.
 *
 * Suppressed completely on lethal hits where all damaged opposing Units reach `0 HP`
 * (the permanent Destroyed wreck supersedes it).
 */
export function recordOpposingImpactContact(
  state: InternalMatchState,
  shooterSide: FactionSide,
  impactPos: Vec3,
  opposingHits: readonly OpposingHitInternal[],
  profile: UnitProfile,
): ImpactContactIntel | null {
  const survivingHits = opposingHits.filter((h) => h.survived);
  if (survivingHits.length === 0) {
    return null;
  }

  let bestBand: QualitativeHitBand | null = null;
  const affectedUnitIds: UnitId[] = [];
  for (const hit of survivingHits) {
    const band = classifyQualitativeHitBand(hit.damage, hit.directHit, profile);
    bestBand = pickHighestHitBand(bestBand, band);
    affectedUnitIds.push(hit.unitId);
  }
  if (bestBand === null) {
    return null;
  }

  const id: IntelId = `ic-${state.turnNumber}-${state.nextIntelSeq}`;
  state.nextIntelSeq += 1;

  const internal: InternalImpactContact = {
    id,
    position: {
      x: impactPos.x,
      y: impactPos.y,
      z: impactPos.z,
    },
    hitBand: bestBand,
    createdOnTurn: state.turnNumber,
    ageTurns: 0,
    affectedUnitIds,
  };

  state.impactContacts[shooterSide].push(internal);
  const projected = projectImpactContact(internal);
  recordIssuedImpactContact(state, shooterSide, projected);
  return projected;
}

export interface ClearedImpactContactsResult {
  readonly observerSide: FactionSide;
  readonly clearedIds: readonly IntelId[];
}

/**
 * Clears Impact Contacts held by the side opposing `destroyedUnit` that either tracked
 * `destroyedUnit` (with no other surviving affected unit) or overlap the newly revealed
 * permanent Destroyed wreck. Callers attach `clearedIds` strictly to timelines viewed by
 * `observerSide`.
 */
export function clearImpactContactsForDestroyedUnit(
  state: InternalMatchState,
  destroyedUnit: InternalUnit,
): ClearedImpactContactsResult {
  const observerSide = oppositeSide(destroyedUnit.side);
  const contacts = state.impactContacts[observerSide];
  if (contacts.length === 0) return { observerSide, clearedIds: [] };

  const livingUnitIds = new Set<UnitId>(
    state.units.filter((u) => u.hp > 0).map((u) => u.id),
  );

  const clearedIds: IntelId[] = [];
  const kept: InternalImpactContact[] = [];

  for (const contact of contacts) {
    const overlapsWreck =
      Math.hypot(contact.position.x - destroyedUnit.x, contact.position.z - destroyedUnit.z) <=
      WRECK_CONTACT_CLEAR_RADIUS_METERS;
    const onlyTrackedDestroyed =
      contact.affectedUnitIds.includes(destroyedUnit.id) &&
      !contact.affectedUnitIds.some((id) => id !== destroyedUnit.id && livingUnitIds.has(id));

    if (overlapsWreck || onlyTrackedDestroyed) {
      clearedIds.push(contact.id);
    } else {
      kept.push(contact);
    }
  }

  state.impactContacts[observerSide].splice(0, contacts.length, ...kept);
  return { observerSide, clearedIds };
}

/**
 * Ages Battlefield Intel owned by the side opposing `endedSide` by 1 opposing turn,
 * automatically expiring Impact Contacts once `ageTurns >= impactContactExpiryTurns` (3).
 */
export function ageObserverIntelOnOpposingTurnEnd(
  state: InternalMatchState,
  endedSide: FactionSide,
): void {
  const observerSide = oppositeSide(endedSide);
  const contacts = state.impactContacts[observerSide];
  const kept: InternalImpactContact[] = [];

  for (const contact of contacts) {
    contact.ageTurns += 1;
    if (contact.ageTurns < COUNTER_BATTERY_CONFIG.impactContactExpiryTurns) {
      kept.push(contact);
    }
  }

  contacts.splice(0, contacts.length, ...kept);
  ageObserverOriginZonesOnOpposingTurnEnd(state, endedSide);
}

/**
 * ADR-0001 terminal descent visibility start time:
 * `visibleFromTime = Math.max(0, Math.max(0.8 * flightTime, impactTime - 0.9))`
 * (for a projectile launching at `launchTimeSec`, shifted by `launchTimeSec`).
 * Strictly withholds launch, ascent, and apex so incoming projectiles reveal only the
 * final terminal descent window (`<= min(0.2 * flightTime, 0.9 s)`).
 */
export function computeTerminalVisibleFromTime(
  flightTimeSec: number,
  launchTimeSec = 0,
): number {
  const safeFlight = Math.max(0, flightTimeSec);
  const impactTime = launchTimeSec + safeFlight;
  const rawVisible = Math.max(
    launchTimeSec,
    Math.max(
      launchTimeSec + BALLISTICS_CONFIG.terminalVisibilityFlightFraction * safeFlight,
      impactTime - BALLISTICS_CONFIG.terminalVisibilityMaxLeadSec,
    ),
  );
  return Math.max(0, rawVisible);
}

export interface RawProjectileFlightRecord {
  readonly projectileId: string;
  readonly shooterSide: FactionSide;
  readonly unitClass: UnitClass;
  readonly ordnanceType: OrdnanceType;
  readonly origin: Vec3;
  readonly initialVelocity: Vec3;
  readonly windAccel: Vec2;
  readonly launchTimeSec: number;
  readonly impactTimeSec: number;
  readonly outOfBounds: boolean;
}

/**
 * Builds an ADR-0001 terminal-masked `MaskedProjectileLaunchedEvent` for incoming opposing fire.
 * Evaluates `(entryPosition, entryVelocity)` strictly at the terminal descent window start and
 * omits hidden launch origin, shooter Unit ID, initial velocity, and muzzle flash.
 */
export function buildMaskedIncomingLaunchEvent(
  record: RawProjectileFlightRecord,
  timelineShiftSec: number,
): MaskedProjectileLaunchedEvent {
  const flightTimeSec = Math.max(0, record.impactTimeSec - record.launchTimeSec);
  const tauEntry = computeTerminalVisibleFromTime(flightTimeSec, 0);
  const accel: Vec3 = {
    x: record.windAccel.x,
    y: -BALLISTICS_CONFIG.gravityMetersPerSecSq,
    z: record.windAccel.z,
  };

  const entryPosition = evaluateParabola(record.origin, record.initialVelocity, accel, tauEntry);
  const entryVelocity: Vec3 = {
    x: record.initialVelocity.x + accel.x * tauEntry,
    y: record.initialVelocity.y + accel.y * tauEntry,
    z: record.initialVelocity.z + accel.z * tauEntry,
  };

  const visibleFromTimeSec = Math.max(0, record.launchTimeSec + tauEntry + timelineShiftSec);
  const impactTimeSec = Math.max(visibleFromTimeSec, record.impactTimeSec + timelineShiftSec);

  return {
    type: 'projectile_launched',
    visibility: 'masked_incoming',
    timeSec: visibleFromTimeSec,
    projectileId: record.projectileId,
    shooterSide: record.shooterSide,
    unitClass: record.unitClass,
    ordnanceType: record.ordnanceType,
    entryPosition,
    entryVelocity,
    windAccel: { x: record.windAccel.x, z: record.windAccel.z },
    visibleFromTimeSec,
    impactTimeSec,
    outOfBounds: record.outOfBounds,
  };
}

/**
 * Rebases an incoming opposing fire timeline so the earliest terminal-masked projectile
 * enters visibility immediately after `preFireBeatSec` (~0.8 s), stripping launch-time
 * flight-duration cues that could otherwise let a client back-calculate the hidden origin.
 */
export function buildMaskedIncomingTimeline(
  viewerSide: FactionSide,
  shooterSide: FactionSide,
  preFireBeatSec: number,
  rawFlights: readonly RawProjectileFlightRecord[],
  rawEvents: readonly TimelineEvent[],
): ResolutionTimeline {
  let earliestRawVisible = Number.POSITIVE_INFINITY;
  for (const flight of rawFlights) {
    const rawVisible = computeTerminalVisibleFromTime(
      flight.impactTimeSec - flight.launchTimeSec,
      flight.launchTimeSec,
    );
    if (rawVisible < earliestRawVisible) {
      earliestRawVisible = rawVisible;
    }
  }

  const beatSec = Math.max(0, preFireBeatSec);
  const shiftSec = Number.isFinite(earliestRawVisible) ? beatSec - earliestRawVisible : beatSec;

  const beatEvent: TurnBeatEvent = {
    type: 'turn_beat',
    timeSec: 0,
    durationSec: beatSec,
    side: shooterSide,
  };

  const projectedEvents: TimelineEvent[] = [beatEvent];

  for (const flight of rawFlights) {
    projectedEvents.push(buildMaskedIncomingLaunchEvent(flight, shiftSec));
  }

  for (const evt of rawEvents) {
    // Strip unmasked launches and opponent-private Impact Contacts from viewer's incoming timeline
    if (evt.type === 'projectile_launched') continue;
    if (evt.type === 'impact_contact_plotted') continue;
    projectedEvents.push({
      ...evt,
      timeSec: Math.max(beatSec, evt.timeSec + shiftSec),
    });
  }

  projectedEvents.sort((a, b) => a.timeSec - b.timeSec);

  let durationSec = beatSec;
  for (const evt of projectedEvents) {
    if (evt.timeSec > durationSec) {
      durationSec = evt.timeSec;
    }
  }

  return {
    viewerSide,
    durationSec,
    events: projectedEvents,
  };
}

/**
 * Joins the masked recaps of two Fire Actions of one turn, in the order they were fired
 * (ADR-0006). Each recap is already rebased to start with its own pre-fire beat, so playing the
 * second after the first ends shows the opponent nothing about when either Unit really launched.
 */
export function concatMaskedIncomingTimelines(
  first: ResolutionTimeline,
  second: ResolutionTimeline,
): ResolutionTimeline {
  const shiftSec = first.durationSec;
  const shifted = second.events.map((evt): TimelineEvent => {
    if (evt.type === 'projectile_launched' && evt.visibility === 'masked_incoming') {
      return {
        ...evt,
        timeSec: evt.timeSec + shiftSec,
        visibleFromTimeSec: evt.visibleFromTimeSec + shiftSec,
        impactTimeSec: evt.impactTimeSec + shiftSec,
      };
    }
    return { ...evt, timeSec: evt.timeSec + shiftSec };
  });
  return {
    viewerSide: first.viewerSide,
    durationSec: first.durationSec + second.durationSec,
    events: [...first.events, ...shifted],
  };
}

/**
 * Adds the EM Origin Zone of an Overclock to the opponent's recap of the turn, always at the very
 * start: where in its turn the opponent Overclocked is not shown.
 */
export function announceEmOriginZone(
  recap: ResolutionTimeline,
  plotted: OriginZonePlottedEvent | null,
): ResolutionTimeline {
  if (plotted === null) return recap;
  const [first, ...rest] = recap.events;
  return { ...recap, events: [...(first ? [first] : []), { ...plotted, timeSec: 0 }, ...rest] };
}
