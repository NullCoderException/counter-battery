import {
  BALLISTICS_CONFIG,
  UNIT_PROFILES,
  type AimSolution,
  type CraterPatch,
  type FactionSide,
  type ImpactContactPlottedEvent,
  type IntelId,
  type MatchEndedEvent,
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
import { carveCrater } from './crater';
import {
  clearOriginZoneForDestroyedUnit,
  recordFireOriginZone,
} from './counter-battery';
import {
  buildMaskedIncomingTimeline,
  clearImpactContactsForDestroyedUnit,
  recordOpposingImpactContact,
  type RawProjectileFlightRecord,
} from './fog-of-war';
import { recordFireAction, recordTurnUnits } from './history';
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

function eventOrderPriority(event: TimelineEvent): number {
  switch (event.type) {
    case 'turn_beat':
      return 0;
    case 'unit_moved':
      return 1;
    case 'projectile_launched':
      return 2;
    case 'projectile_impacted':
      return 3;
    case 'impact_contact_plotted':
      return 4;
    case 'unit_destroyed':
      return 5;
    case 'origin_zone_plotted':
      return 6;
    case 'deployment_zone_cleared':
      return 7;
    case 'ai_held_fire':
      return 8;
    case 'turn_ended':
      return 9;
    case 'match_ended':
      return 10;
  }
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
 * Resolves a Unit's Fire Action (single Howitzer shell or 6-rocket MLRS ripple Salvo)
 * synchronously in strict chronological impact order:
 * - Pre-samples all projectiles deterministically from `state.prng`.
 * - Resolves impacts earliest-first against current terrain and living Unit hitboxes so
 *   earlier Craters and mid-Salvo Unit destructions take effect immediately while
 *   remaining rockets continue flying and carving Craters.
 * - Places Units with `reloadCooldownTurns > 0` (MLRS) on passive Reload Cooldown.
 */
export interface ResolveFireSalvoOptions {
  /** Pre-fire beat duration (s) when projecting masked incoming opposing fire. */
  readonly preFireBeatSec?: number;
}

export function resolveFireSalvo(
  state: InternalMatchState,
  unit: InternalUnit,
  aim: AimSolution,
  viewerSide: FactionSide,
  options: ResolveFireSalvoOptions = {},
): ResolutionTimeline {
  const profile = UNIT_PROFILES[unit.unitClass];
  const windAccel: Vec2 = computeUnitWindAccel(state.wind, unit.unitClass);
  const origin: Vec3 = {
    x: unit.x,
    y: sampleHeight(state.heights, unit.x, unit.z),
    z: unit.z,
  };

  const pending: PlannedProjectile[] = [];
  for (let i = 0; i < profile.salvoCount; i += 1) {
    const projectileId = `proj-${state.turnNumber}-${state.nextProjectileSeq}`;
    state.nextProjectileSeq += 1;
    pending.push({
      index: i,
      projectileId,
      launchTimeSec: i * profile.salvoIntervalSec,
      origin,
      initialVelocity: sampleDispersedVelocity(aim, profile, state.prng),
    });
  }

  unit.fireActionSpent = true;
  if (profile.reloadCooldownTurns > 0) {
    unit.reloadCooldownTurns = profile.reloadCooldownTurns;
  }
  state.activatedUnitId = unit.id;
  if (unit.side === 'player') {
    state.playerShotsFired += 1;
  } else {
    state.aiShotsFired += 1;
  }

  const recordProjectile = recordFireAction(state, unit, profile.ordnanceType, aim, origin);

  const events: TimelineEvent[] = [];
  const rawFlights: RawProjectileFlightRecord[] = [];
  let maxImpactTimeSec = 0;

  // Every Fire Action (even out-of-bounds) updates Counter-Battery Lock, plots an Origin Zone
  // on the opposing FactionView, replaces that Unit's prior zone, and clears Turn 1 Deployment Zone.
  const radarOutcome = recordFireOriginZone(state, unit, viewerSide, 0);
  if (radarOutcome.plottedEvent) {
    events.push(radarOutcome.plottedEvent);
  }
  if (radarOutcome.deploymentClearedEvent) {
    events.push(radarOutcome.deploymentClearedEvent);
  }

  while (pending.length > 0) {
    const hitboxes = buildLivingUnitHitboxes(state.units, state.heights);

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
      shooterSide: unit.side,
      unitClass: unit.unitClass,
      ordnanceType: profile.ordnanceType,
      origin: resolved.origin,
      initialVelocity: resolved.initialVelocity,
      windAccel,
      launchTimeSec: resolved.launchTimeSec,
      impactTimeSec: bestAbsTime,
      outOfBounds: impact.outOfBounds,
    });

    let craterPatch: CraterPatch | null = null;
    let friendlyDamage: ProjectileImpactedEvent['friendlyDamage'] = [];
    let destroyedUnits: readonly InternalUnit[] = [];
    let plottedImpactContact: ImpactContactPlottedEvent['intel'] | null = null;
    const clearedImpactContactsByUnit = new Map<UnitId, readonly IntelId[]>();
    const clearedOriginZoneByUnit = new Map<UnitId, IntelId>();

    if (!impact.outOfBounds) {
      // Resolve direct/Splash damage against pre-crater Unit ground-base coordinates,
      // then carve Crater so living Units and Destroyed wrecks settle into it immediately.
      const combatRes = resolveImpactDamage(
        state,
        impact.position,
        impact.directHitUnitId,
        unit.side,
        viewerSide,
        profile,
      );
      friendlyDamage = combatRes.friendlyDamage;
      destroyedUnits = combatRes.destroyedUnits;

      const craterCenter: Vec3 = {
        x: impact.position.x,
        y: sampleHeight(state.heights, impact.position.x, impact.position.z),
        z: impact.position.z,
      };
      craterPatch = carveCrater(state.heights, craterCenter, profile.crater);
      state.cratersCarved += 1;

      // Clear superseded Impact Contacts and Origin Zones for any Unit destroyed on this impact
      for (const destroyedUnit of destroyedUnits) {
        const cleared = clearImpactContactsForDestroyedUnit(state, destroyedUnit, viewerSide);
        if (cleared.length > 0) {
          clearedImpactContactsByUnit.set(destroyedUnit.id, cleared);
        }
        const clearedOriginZoneId = clearOriginZoneForDestroyedUnit(
          state,
          destroyedUnit,
          viewerSide,
        );
        if (clearedOriginZoneId !== null) {
          clearedOriginZoneByUnit.set(destroyedUnit.id, clearedOriginZoneId);
        }
      }

      // Record blast-anchored qualitative Impact Contact ONLY for surviving opposing Units
      const createdContact = recordOpposingImpactContact(
        state,
        unit.side,
        impact.position,
        combatRes.opposingHits,
        profile,
      );
      if (createdContact && unit.side === viewerSide) {
        plottedImpactContact = createdContact;
      }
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
      shooterSide: unit.side,
      unitId: unit.id,
      unitClass: unit.unitClass,
      ordnanceType: profile.ordnanceType,
      origin: resolved.origin,
      initialVelocity: resolved.initialVelocity,
      windAccel,
      launchTimeSec: resolved.launchTimeSec,
      impactTimeSec: bestAbsTime,
      outOfBounds: impact.outOfBounds,
    };

    const impactEvent: ProjectileImpactedEvent = {
      type: 'projectile_impacted',
      timeSec: bestAbsTime,
      projectileId: resolved.projectileId,
      shooterSide: unit.side,
      ordnanceType: profile.ordnanceType,
      position: impact.position,
      outOfBounds: impact.outOfBounds,
      craterPatch,
      friendlyDamage,
    };

    events.push(launchEvent, impactEvent);
    if (plottedImpactContact) {
      events.push({
        type: 'impact_contact_plotted',
        timeSec: bestAbsTime,
        intel: plottedImpactContact,
      });
    }
    if (destroyedUnits.length > 0) {
      events.push(
        ...buildUnitDestroyedEvents(
          destroyedUnits,
          state.heights,
          bestAbsTime,
          state.turnNumber,
          clearedImpactContactsByUnit,
          clearedOriginZoneByUnit,
        ),
      );
    }
  }

  events.sort((a, b) => {
    if (Math.abs(a.timeSec - b.timeSec) > 1e-9) {
      return a.timeSec - b.timeSec;
    }
    return eventOrderPriority(a) - eventOrderPriority(b);
  });

  recordTurnUnits(state);

  const matchOutcome = evaluateMatchOutcome(state);
  if (matchOutcome !== null) {
    const matchEndedEvent: MatchEndedEvent = {
      type: 'match_ended',
      timeSec: maxImpactTimeSec,
      outcome: matchOutcome,
    };
    events.push(matchEndedEvent);
  }

  if (unit.side !== viewerSide) {
    return buildMaskedIncomingTimeline(
      viewerSide,
      unit.side,
      options.preFireBeatSec ?? 0.8,
      rawFlights,
      events,
    );
  }

  return {
    viewerSide,
    durationSec: maxImpactTimeSec,
    events,
  };
}

/**
 * Passively decrements Reload Cooldown at the end of a friendly turn for Units that
 * did NOT fire on that turn—clearing an MLRS's 1-turn Reload Cooldown at the end of
 * the next friendly turn regardless of which Unit activated.
 */
export function advanceSideReloadCooldownsOnTurnEnd(
  state: InternalMatchState,
  endedSide: FactionSide,
): void {
  for (const unit of state.units) {
    if (unit.side !== endedSide || unit.hp <= 0) continue;
    if (unit.reloadCooldownTurns > 0 && !unit.fireActionSpent) {
      unit.reloadCooldownTurns -= 1;
    }
  }
}

/**
 * Computes the predicted horizontal ground spread footprint radius (meters) for a
 * multi-rocket Salvo around `landingPoint` under zero-wind preview conditions.
 * Returns `null` for single-shell weapons (`salvoCount <= 1`) or zero-dispersion profiles.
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
