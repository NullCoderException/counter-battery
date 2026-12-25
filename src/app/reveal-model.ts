import type {
  RevealClosestMiss,
  RevealDamageEntry,
  RevealImpactPoint,
  RevealOverlayModel,
  RevealPipSpends,
  RevealRadarLoss,
  RevealScootTrack,
  RevealUnitMarker,
} from '../contracts/client';
import {
  UNIT_PROFILES,
  fireActionPipCost,
  isChaff,
  type CommandPipCost,
  type FactionSide,
  type RevealedAction,
  type RevealedMatchHistory,
  type RevealedUnitState,
} from '../contracts/sim';

/** Command Pips one recorded action spent. */
export function revealedPipCost(action: RevealedAction): CommandPipCost {
  if (action.type === 'scoot') return action.commandPipCost;
  return action.type === 'fire' ? fireActionPipCost(action.unitClass, action.ordnanceType) : 1;
}

/**
 * Projects the unmasked match record into the static post-match Reveal overlay (issue #79).
 *
 * The only input is `RevealedMatchHistory`, which `MatchEngine.getRevealedHistory()` withholds
 * until the match is decided, so nothing here can run against a match still in play (ADR-0001).
 *
 * Closest miss: for each enemy Unit, the player's nearest impact that could not have damaged it,
 * meaning it landed farther away over the ground than the firing weapon's splash radius. Damage
 * falls to zero at that radius, so every such impact is a true miss. Enemy Units only move on
 * the AI's turn, so the distance is measured to where the Unit stood when the player's turn
 * began, and Units already destroyed by then are skipped.
 */
export function buildRevealOverlayModel(
  history: RevealedMatchHistory,
  viewerSide: FactionSide = 'north',
): RevealOverlayModel {
  const scootTracks: RevealScootTrack[] = [];
  const impacts: RevealImpactPoint[] = [];
  const damageLog: RevealDamageEntry[] = [];
  const closestByUnit = new Map<string, RevealClosestMiss>();
  const spends = {
    north: { fire: 0, chaff: 0, scoot: 0, reload: 0, overclock: 0 },
    south: { fire: 0, chaff: 0, scoot: 0, reload: 0, overclock: 0 },
  };
  const radarLosses: RevealRadarLoss[] = [];

  let units: readonly RevealedUnitState[] = history.initialUnits;

  for (const turn of history.turns) {
    const unitsAtStart = units;
    for (const side of turn.radarLost) radarLosses.push({ side, turnNumber: turn.turnNumber });
    for (const action of turn.actions) {
      const firesChaff = action.type === 'fire' && isChaff(action.ordnanceType);
      spends[action.side][firesChaff ? 'chaff' : action.type] +=
        revealedPipCost(action);
      // Chaff was never aimed at anyone, so it is neither an impact nor a miss.
      if (firesChaff) continue;
      if (action.type === 'reload' || action.type === 'overclock') continue;
      if (action.type === 'scoot') {
        scootTracks.push({
          unitId: action.unitId,
          side: action.side,
          turnNumber: turn.turnNumber,
          waypoints: action.waypoints,
        });
        continue;
      }
      const splashRadius = UNIT_PROFILES[action.unitClass].splashRadiusMeters;
      for (const projectile of action.projectiles) {
        if (projectile.outOfBounds) continue;
        const position = projectile.impactPosition;
        impacts.push({
          projectileId: projectile.projectileId,
          side: action.side,
          turnNumber: turn.turnNumber,
          position,
        });
        if (action.side !== viewerSide) continue;
        for (const target of unitsAtStart) {
          if (target.side === viewerSide || target.hp <= 0) continue;
          const distanceMeters = Math.hypot(
            position.x - target.position.x,
            position.z - target.position.z,
          );
          if (distanceMeters <= splashRadius) continue;
          const best = closestByUnit.get(target.unitId);
          if (best && best.distanceMeters <= distanceMeters) continue;
          closestByUnit.set(target.unitId, {
            targetUnitId: target.unitId,
            targetUnitClass: target.unitClass,
            targetPosition: target.position,
            projectileId: projectile.projectileId,
            impactPosition: position,
            turnNumber: turn.turnNumber,
            distanceMeters,
          });
        }
      }
    }

    if (turn.unitsAtEnd.length === 0) continue;
    for (const after of turn.unitsAtEnd) {
      const before = unitsAtStart.find((u) => u.unitId === after.unitId);
      if (!before || after.hp >= before.hp) continue;
      damageLog.push({
        turnNumber: turn.turnNumber,
        actingSide: turn.side,
        unitId: after.unitId,
        unitSide: after.side,
        unitClass: after.unitClass,
        damage: before.hp - after.hp,
        remainingHp: Math.max(0, after.hp),
        destroyed: after.hp <= 0,
      });
    }
    units = turn.unitsAtEnd;
  }

  const enemyUnits: RevealUnitMarker[] = units
    .filter((u) => u.side !== viewerSide)
    .map((u) => ({
      unitId: u.unitId,
      unitClass: u.unitClass,
      position: u.position,
      hp: Math.max(0, u.hp),
      maxHp: UNIT_PROFILES[u.unitClass].maxHp,
      destroyed: u.hp <= 0,
    }));

  const closestMisses: RevealClosestMiss[] = [];
  for (const unit of enemyUnits) {
    const miss = closestByUnit.get(unit.unitId);
    if (miss) closestMisses.push(miss);
  }

  const enemySide: FactionSide = viewerSide === 'north' ? 'south' : 'north';
  const pipSpends: RevealPipSpends[] = [viewerSide, enemySide].map((side) => ({
    side,
    ...spends[side],
  }));

  return {
    viewerSide,
    enemyUnits,
    scootTracks,
    impacts,
    closestMisses,
    damageLog,
    pipSpends,
    radarLosses,
  };
}
