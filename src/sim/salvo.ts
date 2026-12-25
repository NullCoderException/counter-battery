import {
  BALLISTICS_CONFIG,
  TIMELINE_CONFIG,
  UNIT_PROFILES,
  fireActionPipCost,
  hasRadar,
  isChaff,
  CHAFF_CONFIG,
  type AimSolution,
  type ChaffCloudView,
  type CraterPatch,
  type ImpactContactPlottedEvent,
  type IntelId,
  type MatchEndedEvent,
  type OrdnanceType,
  type ProjectileImpactedEvent,
  type ResolutionTimeline,
  type TimelineEvent,
  type UnitId,
  type UnitProfile,
  type Vec2,
  type Vec3,
  type VisibleProjectileLaunchedEvent,
} from '../contracts/sim';
import {
  computeInitialVelocity,
  computeMuzzleSpeed,
  normalizeAzimuthDeg,
  traceBallisticImpact,
  type BallisticImpactResult,
} from './ballistics';
import {
  buildLivingUnitHitboxes,
  buildUnitDestroyedEvents,
  evaluateMatchOutcome,
  resolveImpactDamage,
} from './combat';
import { cloneChaffCloud, deployChaffCloud } from './chaff';
import { carveCrater } from './crater';
import {
  clearOriginZoneForDestroyedUnit,
  hasLivingRadar,
  recordFireOriginZone,
} from './counter-battery';
import {
  buildMaskedIncomingTimeline,
  clearImpactContactsForDestroyedUnit,
  oppositeSide,
  recordOpposingImpactContact,
  type RawProjectileFlightRecord,
} from './fog-of-war';
import { recordFireAction, recordRadarLost, recordTurnUnits } from './history';
import type { Prng } from './prng';
import type { InternalMatchState, InternalUnit } from './snapshot';
import { sampleHeight } from './terrain';
import { computeUnitWindAccel } from './wind';

interface PlannedProjectile {
  readonly index: number;
  readonly projectileId: string;
  readonly launchTimeSec: number;
  readonly origin: Vec3;
  readonly initialVelocity: Vec3;
}

export interface FireSalvoResolution {
  /** Unmasked timeline projected strictly for the acting shooter's side. */
  readonly actorTimeline: ResolutionTimeline;
  /** ADR-0001 terminal-masked incoming timeline projected strictly for the opposing side. */
  readonly opposingTimeline: ResolutionTimeline;
}

function eventOrderPriority(event: TimelineEvent): number {
  switch (event.type) {
    case 'turn_beat':
      return 0;
    case 'unit_moved':
    case 'unit_reloaded':
    case 'radar_overclocked':
      return 1;
    case 'projectile_launched':
      return 2;
    case 'projectile_impacted':
      return 3;
    case 'impact_contact_plotted':
    case 'chaff_cloud_deployed':
      return 4;
    case 'unit_destroyed':
      return 5;
    case 'origin_zone_plotted':
      return 6;
    case 'deployment_zone_cleared':
      return 7;
    case 'turn_held_fire':
      return 8;
    case 'turn_ended':
      return 9;
    case 'match_ended':
      return 10;
  }
}

function sortTimelineEvents(events: TimelineEvent[]): void {
  events.sort((a, b) => {
    if (Math.abs(a.timeSec - b.timeSec) > 1e-9) {
      return a.timeSec - b.timeSec;
    }
    return eventOrderPriority(a) - eventOrderPriority(b);
  });
}

function cloneCraterPatch(patch: CraterPatch | null): CraterPatch | null {
  if (!patch) return null;
  return {
    dirtyRect: { ...patch.dirtyRect },
    heights: new Float32Array(patch.heights),
    center: { ...patch.center },
    bowlRadiusMeters: patch.bowlRadiusMeters,
  };
}

function sampleDispersedVelocity(
  aim: AimSolution,
  profile: UnitProfile,
  prng: Prng,
): Vec3 {
  const nominalSpeed = computeMuzzleSpeed(profile, aim.powerPct);
  const { azimuthDeg: azBound, elevationDeg: elBound, speedPct: speedBound } = profile.dispersion;
  const hasDispersion = azBound > 0 || elBound > 0 || speedBound > 0;
  if (!hasDispersion) {
    return computeInitialVelocity(aim, nominalSpeed);
  }

  const azOffset = (prng.next() * 2 - 1) * azBound;
  const elOffset = (prng.next() * 2 - 1) * elBound;
  const speedScale = 1 + (prng.next() * 2 - 1) * (speedBound / 100);

  const perturbedAim: AimSolution = {
    azimuthDeg: normalizeAzimuthDeg(aim.azimuthDeg + azOffset),
    elevationDeg: aim.elevationDeg + elOffset,
    powerPct: aim.powerPct,
  };
  return computeInitialVelocity(perturbedAim, nominalSpeed * speedScale);
}

/**
 * Resolves a Unit's Fire Action (two Howitzer shells or a 6-rocket MLRS ripple Salvo), spending
 * its Command Pips and emptying a rack that needs Manual Reload. The caller has checked both, that
 * the Unit is armed, and that it carries `ordnanceType`.
 *
 * A Chaff round flies like any other shell and plots an Origin Zone like any other shot, but bursts
 * into a Chaff Cloud and leaves the Howitzer its Fire Action for the turn (issue #136). It flies past Units instead of hitting them, so where it bursts can never tell
 * its side that a hidden Unit is there (ADR-0001).
 *
 * Resolves synchronously in strict chronological impact order, producing both:
 * - `actorTimeline`: projected strictly for `unit.side` (unmasked launch, own friendly damage, own Impact Contacts).
 * - `opposingTimeline`: ADR-0001 terminal-masked incoming recap projected strictly for `oppositeSide(unit.side)`
 *   (`turn_beat`, masked terminal descent, impacts with opposing friendly damage, `origin_zone_plotted`, etc.).
 */
export function resolveFireSalvo(
  state: InternalMatchState,
  unit: InternalUnit,
  ordnanceType: OrdnanceType,
  aim: AimSolution,
): FireSalvoResolution {
  const actorSide = unit.side;
  const opposingSide = oppositeSide(actorSide);
  const profile = UNIT_PROFILES[unit.unitClass];
  const windAccel: Vec2 = computeUnitWindAccel(state.wind, unit.unitClass);
  const origin: Vec3 = {
    x: unit.x,
    y: sampleHeight(state.heights, unit.x, unit.z),
    z: unit.z,
  };

  // Chaff is one round, laid exactly where it is aimed.
  const firesChaff = isChaff(ordnanceType);
  const projectileCount = firesChaff ? 1 : profile.salvoCount;

  const pending: PlannedProjectile[] = [];
  for (let i = 0; i < projectileCount; i += 1) {
    const projectileId = `proj-${state.turnNumber}-${state.nextProjectileSeq}`;
    state.nextProjectileSeq += 1;
    pending.push({
      index: i,
      projectileId,
      launchTimeSec: i * profile.salvoIntervalSec,
      origin,
      initialVelocity: firesChaff
        ? computeInitialVelocity(aim, computeMuzzleSpeed(profile, aim.powerPct))
        : sampleDispersedVelocity(aim, profile, state.prng),
    });
  }

  if (!firesChaff || CHAFF_CONFIG.spendsFireAction) unit.fireActionSpent = true;
  if (profile.requiresManualReload) {
    unit.needsReload = true;
  }
  state.remainingCommandPips -= fireActionPipCost(unit.unitClass, ordnanceType);
  if (firesChaff) {
    unit.remainingChaffRounds -= 1;
  } else {
    state.shotsFired[actorSide] += 1;
  }

  const recordProjectile = recordFireAction(state, unit, ordnanceType, aim, origin);

  const actorEvents: TimelineEvent[] = [];
  const opposingRawEvents: TimelineEvent[] = [];
  const rawFlights: RawProjectileFlightRecord[] = [];
  let maxImpactTimeSec = 0;

  // Every Fire Action (even out-of-bounds) updates Counter-Battery Lock, plots an Origin Zone
  // on the opposing FactionView, replaces that Unit's prior zone, and clears Turn 1 Deployment Zone.
  // These events belong strictly to `opposingSide` (ADR-0002).
  const radarOutcome = recordFireOriginZone(state, unit, 0);
  opposingRawEvents.push(radarOutcome.plottedEvent);
  if (radarOutcome.deploymentClearedEvent) {
    opposingRawEvents.push(radarOutcome.deploymentClearedEvent);
  }

  while (pending.length > 0) {
    const hitboxes = firesChaff ? [] : buildLivingUnitHitboxes(state.units, state.heights);

    let bestPos = 0;
    let bestImpact: BallisticImpactResult | null = null;
    let bestAbsTime = Number.POSITIVE_INFINITY;

    for (let i = 0; i < pending.length; i += 1) {
      const candidate = pending[i]!;
      const impact = traceBallisticImpact(
        candidate.origin,
        candidate.initialVelocity,
        windAccel,
        state.heights,
        hitboxes,
        unit.id,
      );
      const absTime = candidate.launchTimeSec + impact.timeSec;
      if (
        absTime < bestAbsTime - 1e-9 ||
        (Math.abs(absTime - bestAbsTime) <= 1e-9 &&
          candidate.index < pending[bestPos]!.index)
      ) {
        bestAbsTime = absTime;
        bestPos = i;
        bestImpact = impact;
      }
    }

    const resolved = pending.splice(bestPos, 1)[0]!;
    const impact = bestImpact!;
    if (bestAbsTime > maxImpactTimeSec) {
      maxImpactTimeSec = bestAbsTime;
    }

    rawFlights.push({
      projectileId: resolved.projectileId,
      shooterSide: actorSide,
      unitClass: unit.unitClass,
      ordnanceType,
      origin: resolved.origin,
      initialVelocity: resolved.initialVelocity,
      windAccel,
      launchTimeSec: resolved.launchTimeSec,
      impactTimeSec: bestAbsTime,
      outOfBounds: impact.outOfBounds,
    });

    let craterPatch: CraterPatch | null = null;
    let actorFriendlyDamage: ProjectileImpactedEvent['friendlyDamage'] = [];
    let opposingFriendlyDamage: ProjectileImpactedEvent['friendlyDamage'] = [];
    let destroyedUnits: readonly InternalUnit[] = [];
    let chaffCloud: ChaffCloudView | null = null;
    let plottedImpactContact: ImpactContactPlottedEvent['intel'] | null = null;
    const actorClearedContactsByUnit = new Map<UnitId, readonly IntelId[]>();
    const opposingClearedContactsByUnit = new Map<UnitId, readonly IntelId[]>();
    const actorClearedOriginZoneByUnit = new Map<UnitId, IntelId>();
    const opposingClearedOriginZoneByUnit = new Map<UnitId, IntelId>();

    if (firesChaff) {
      if (!impact.outOfBounds) {
        chaffCloud = deployChaffCloud(state, resolved.projectileId, impact.position);
      }
    } else if (!impact.outOfBounds) {
      // Resolve direct/Splash damage against pre-crater Unit ground-base coordinates,
      // then carve Crater so living Units and Destroyed wrecks settle into it immediately.
      const combatRes = resolveImpactDamage(
        state,
        impact.position,
        impact.directHitUnitId,
        actorSide,
        profile,
      );
      actorFriendlyDamage = combatRes.friendlyDamageBySide[actorSide];
      opposingFriendlyDamage = combatRes.friendlyDamageBySide[opposingSide];
      destroyedUnits = combatRes.destroyedUnits;

      const craterCenter: Vec3 = {
        x: impact.position.x,
        y: sampleHeight(state.heights, impact.position.x, impact.position.z),
        z: impact.position.z,
      };
      craterPatch = carveCrater(state.heights, craterCenter, profile.crater);
      state.cratersCarved += 1;

      // Clear superseded Impact Contacts and Origin Zones for any Unit destroyed on this impact,
      // attributing cleared IDs strictly to the side that owned that intel (ADR-0001).
      for (const destroyedUnit of destroyedUnits) {
        if (hasRadar(destroyedUnit.unitClass) && !hasLivingRadar(state, destroyedUnit.side)) {
          recordRadarLost(state, destroyedUnit.side);
        }
        const clearedContacts = clearImpactContactsForDestroyedUnit(state, destroyedUnit);
        if (clearedContacts.clearedIds.length > 0) {
          if (clearedContacts.observerSide === actorSide) {
            actorClearedContactsByUnit.set(destroyedUnit.id, clearedContacts.clearedIds);
          } else {
            opposingClearedContactsByUnit.set(destroyedUnit.id, clearedContacts.clearedIds);
          }
        }
        const clearedOrigin = clearOriginZoneForDestroyedUnit(state, destroyedUnit);
        if (clearedOrigin !== null) {
          if (clearedOrigin.observerSide === actorSide) {
            actorClearedOriginZoneByUnit.set(destroyedUnit.id, clearedOrigin.clearedOriginZoneId);
          } else {
            opposingClearedOriginZoneByUnit.set(destroyedUnit.id, clearedOrigin.clearedOriginZoneId);
          }
        }
      }

      // Record blast-anchored qualitative Impact Contact ONLY for surviving opposing Units
      // (observed strictly by `actorSide`).
      plottedImpactContact = recordOpposingImpactContact(
        state,
        actorSide,
        impact.position,
        combatRes.opposingHits,
        profile,
      );
    }

    recordProjectile?.({
      projectileId: resolved.projectileId,
      origin: { ...resolved.origin },
      initialVelocity: { ...resolved.initialVelocity },
      windAccel: { ...windAccel },
      launchTimeSec: resolved.launchTimeSec,
      impactTimeSec: bestAbsTime,
      impactPosition: { ...impact.position },
      outOfBounds: impact.outOfBounds,
      craterPatch,
    });

    const launchEvent: VisibleProjectileLaunchedEvent = {
      type: 'projectile_launched',
      visibility: 'visible',
      timeSec: resolved.launchTimeSec,
      projectileId: resolved.projectileId,
      shooterSide: actorSide,
      unitId: unit.id,
      unitClass: unit.unitClass,
      ordnanceType,
      origin: resolved.origin,
      initialVelocity: resolved.initialVelocity,
      windAccel,
      launchTimeSec: resolved.launchTimeSec,
      impactTimeSec: bestAbsTime,
      outOfBounds: impact.outOfBounds,
    };

    const actorImpactEvent: ProjectileImpactedEvent = {
      type: 'projectile_impacted',
      timeSec: bestAbsTime,
      projectileId: resolved.projectileId,
      shooterSide: actorSide,
      ordnanceType,
      position: impact.position,
      outOfBounds: impact.outOfBounds,
      craterPatch,
      friendlyDamage: actorFriendlyDamage,
    };

    const opposingImpactEvent: ProjectileImpactedEvent = {
      type: 'projectile_impacted',
      timeSec: bestAbsTime,
      projectileId: resolved.projectileId,
      shooterSide: actorSide,
      ordnanceType,
      position: { ...impact.position },
      outOfBounds: impact.outOfBounds,
      craterPatch: cloneCraterPatch(craterPatch),
      friendlyDamage: opposingFriendlyDamage,
    };

    actorEvents.push(launchEvent, actorImpactEvent);
    opposingRawEvents.push(opposingImpactEvent);

    if (plottedImpactContact) {
      actorEvents.push({
        type: 'impact_contact_plotted',
        timeSec: bestAbsTime,
        intel: plottedImpactContact,
      });
    }
    if (chaffCloud) {
      const deployed = { type: 'chaff_cloud_deployed', timeSec: bestAbsTime } as const;
      actorEvents.push({ ...deployed, cloud: chaffCloud });
      opposingRawEvents.push({ ...deployed, cloud: cloneChaffCloud(chaffCloud) });
    }
    if (destroyedUnits.length > 0) {
      actorEvents.push(
        ...buildUnitDestroyedEvents(
          destroyedUnits,
          state.heights,
          bestAbsTime,
          state.turnNumber,
          actorClearedContactsByUnit,
          actorClearedOriginZoneByUnit,
        ),
      );
      opposingRawEvents.push(
        ...buildUnitDestroyedEvents(
          destroyedUnits,
          state.heights,
          bestAbsTime,
          state.turnNumber,
          opposingClearedContactsByUnit,
          opposingClearedOriginZoneByUnit,
        ),
      );
    }
  }

  sortTimelineEvents(actorEvents);
  sortTimelineEvents(opposingRawEvents);

  recordTurnUnits(state);

  const matchOutcome = evaluateMatchOutcome(state);
  if (matchOutcome !== null) {
    const matchEndedEvent: MatchEndedEvent = {
      type: 'match_ended',
      timeSec: maxImpactTimeSec,
      outcome: matchOutcome,
    };
    actorEvents.push(matchEndedEvent);
    opposingRawEvents.push(matchEndedEvent);
  }

  const actorTimeline: ResolutionTimeline = {
    viewerSide: actorSide,
    durationSec: maxImpactTimeSec,
    events: actorEvents,
  };

  const opposingTimeline = buildMaskedIncomingTimeline(
    opposingSide,
    actorSide,
    TIMELINE_CONFIG.preFireBeatSec,
    rawFlights,
    opposingRawEvents,
  );

  return {
    actorTimeline,
    opposingTimeline,
  };
}

/**
 * Computes the predicted horizontal ground spread footprint radius (meters) for a
 * multi-projectile Fire Action around `landingPoint` under zero-wind preview conditions.
 * Returns `null` for single-projectile weapons (`salvoCount <= 1`) or zero-dispersion profiles.
 */
export function computeSalvoDispersionRadius(
  origin: Vec3,
  aim: AimSolution,
  profile: UnitProfile,
  landingPoint: Vec3 | null,
): number | null {
  const { azimuthDeg: azBound, elevationDeg: elBound, speedPct: speedBound } = profile.dispersion;
  if (profile.salvoCount <= 1 || (azBound <= 0 && elBound <= 0 && speedBound <= 0)) {
    return null;
  }
  if (!landingPoint) {
    return null;
  }

  const nominalSpeed = computeMuzzleSpeed(profile, aim.powerPct);
  const g = BALLISTICS_CONFIG.gravityMetersPerSecSq;
  const deltaY = landingPoint.y - origin.y;
  const signs = [-1, 0, 1] as const;
  let maxRadius = 0;

  for (const sAz of signs) {
    for (const sEl of signs) {
      for (const sSpd of signs) {
        if (sAz === 0 && sEl === 0 && sSpd === 0) continue;
        const v0 = computeInitialVelocity(
          {
            azimuthDeg: normalizeAzimuthDeg(aim.azimuthDeg + sAz * azBound),
            elevationDeg: aim.elevationDeg + sEl * elBound,
            powerPct: aim.powerPct,
          },
          nominalSpeed * (1 + (sSpd * speedBound) / 100),
        );
        const disc = v0.y * v0.y - 2 * g * deltaY;
        if (disc < 0) continue;
        const flightTime = (v0.y + Math.sqrt(disc)) / g;
        if (flightTime <= 0) continue;
        const lx = origin.x + v0.x * flightTime;
        const lz = origin.z + v0.z * flightTime;
        const dist = Math.hypot(lx - landingPoint.x, lz - landingPoint.z);
        if (dist > maxRadius) {
          maxRadius = dist;
        }
      }
    }
  }

  return Math.max(2.0, maxRadius);
}
