import {
  CHAFF_CONFIG,
  carriesChaff,
  type ChaffCloudView,
  type FactionSide,
  type UnitClass,
  type Vec2,
  type Vec3,
} from '../contracts/sim';
import type { InternalMatchState } from './snapshot';

/** Chaff rounds a fresh Unit of this class carries. */
export function startingChaffRounds(unitClass: UnitClass): number {
  return carriesChaff(unitClass) ? CHAFF_CONFIG.roundsPerHowitzer : 0;
}

export function isInsideChaff(clouds: readonly ChaffCloudView[], at: Vec2): boolean {
  return clouds.some(
    (c) => Math.hypot(at.x - c.center.x, at.z - c.center.z) <= c.radiusMeters,
  );
}

/** Origin Zone multiplier (`chaffMult`) of a Unit at `at`: the same in one cloud as in several. */
export function chaffMultiplierAt(clouds: readonly ChaffCloudView[], at: Vec2): number {
  return isInsideChaff(clouds, at) ? CHAFF_CONFIG.originZoneMultiplier : 1;
}

export function cloneChaffCloud(cloud: ChaffCloudView): ChaffCloudView {
  return { ...cloud, center: { ...cloud.center } };
}

/** Hangs a cloud where the active side's Chaff round burst. */
export function deployChaffCloud(
  state: InternalMatchState,
  projectileId: string,
  burst: Vec3,
): ChaffCloudView {
  const cloud: ChaffCloudView = {
    // Both sides see the projectile, so its ID tells the opponent nothing new.
    id: `chaff-${projectileId}`,
    side: state.activeSide,
    center: { ...burst },
    radiusMeters: CHAFF_CONFIG.cloudRadiusMeters,
    createdOnTurn: state.turnNumber,
    lastTurn: state.turnNumber + CHAFF_CONFIG.cloudDurationTurns,
  };
  state.chaffClouds.push(cloud);
  return cloneChaffCloud(cloud);
}

/** Disperses `endedSide`'s clouds whose last turn is over. Call before the turn number moves on. */
export function expireChaffClouds(state: InternalMatchState, endedSide: FactionSide): void {
  const kept = state.chaffClouds.filter(
    (c) => c.side !== endedSide || state.turnNumber < c.lastTurn,
  );
  state.chaffClouds.splice(0, state.chaffClouds.length, ...kept);
}
