/**
 * The Chaff bots of issue #107. Registered in `bots.ts`, which documents the interface and the rules
 * for bots.
 */

import {
  CHAFF_CONFIG,
  type AimSolution,
  type ChaffCloudView,
  type FactionView,
  type FriendlyUnitView,
  type TurnCommand,
  type Vec2,
} from '../../src/contracts/sim';
import { readRadarMasking } from '../../src/sim';
import type { ActionCommand, BotSetup, PlaytestBot } from './bots';
import { createShootAndScoot, END_TURN, isExposed, livingGuns, scoot } from './pip-bots';
import {
  chooseShot,
  collectTargets,
  reloadWithSparePip,
  sampleHeightBilinear,
  solveAim,
  type TargetCandidate,
} from './player-bot';

const CHAFF = 'howitzer_chaff_155mm';
const CHAFF_ELEVATIONS_DEG = [60, 75, 45] as const;
/** Bursts are tried over each gun, between them, and this far out: the Howitzer cannot fire straight up. */
const OFFSET_METERS = 24;
/** Counts a gun as covered only this far inside the rim, for wind and for its next Scoot. */
const RIM_MARGIN_METERS = 6;

const isUnder = (cloud: ChaffCloudView, at: Vec2, margin = 0) =>
  Math.hypot(at.x - cloud.center.x, at.z - cloud.center.z) <= cloud.radiusMeters - margin;

/** The cloud still hangs there when this side fires on its next turn. */
const lasts = (view: FactionView, cloud: ChaffCloudView) => cloud.lastTurn > view.turnNumber;

const isScreened = (view: FactionView, unit: FriendlyUnitView) =>
  view.chaffClouds.some((c) => lasts(view, c) && isUnder(c, unit.position));

/** The Chaff round that hides the most guns not already under a lasting cloud, the MLRS first. */
function chooseChaff(view: FactionView, setup: BotSetup): TurnCommand | null {
  if (view.remainingCommandPips < 1) return null;
  const shooter = livingGuns(view).find((u) => u.remainingChaffRounds > 0 && !u.fireActionSpent);
  if (!shooter) return null;
  const guns = livingGuns(view).filter((u) => !isScreened(view, u));
  if (guns.length === 0) return null;
  const spots: Vec2[] = guns.length > 1
    ? [{
        x: (guns[0]!.position.x + guns[1]!.position.x) / 2,
        z: (guns[0]!.position.z + guns[1]!.position.z) / 2,
      }]
    : [];
  for (const { position } of guns) {
    spots.push({ x: position.x, z: position.z });
    for (let i = 0; i < 8; i += 1) {
      const angle = (i / 8) * Math.PI * 2;
      spots.push({
        x: position.x + Math.cos(angle) * OFFSET_METERS,
        z: position.z + Math.sin(angle) * OFFSET_METERS,
      });
    }
  }
  let best: { readonly aim: AimSolution; readonly score: number } | null = null;
  for (const spot of spots) {
    const score = guns
      .filter(
        (u) =>
          Math.hypot(u.position.x - spot.x, u.position.z - spot.z) <=
          CHAFF_CONFIG.cloudRadiusMeters - RIM_MARGIN_METERS,
      )
      .reduce((sum, u) => sum + (u.unitClass === 'mlrs' ? 1.5 : 1), 0);
    if (score <= (best?.score ?? 0)) continue;
    const target = { ...spot, y: sampleHeightBilinear(view, spot.x, spot.z) };
    for (const elevation of CHAFF_ELEVATIONS_DEG) {
      const aim = solveAim(view, shooter, target, elevation, setup.windCompensation);
      if (!aim) continue;
      best = { aim, score };
      break;
    }
  }
  return best && { type: 'fire', unitId: shooter.id, aim: best.aim, ordnanceType: CHAFF };
}

const firedChaff = (done: readonly ActionCommand[]) =>
  done.some((c) => c.type === 'fire' && c.ordnanceType === CHAFF);

/** Points per 1.0 of zone multiplier, as for `cover-seeker` in `ridge-bots.ts`. */
const COVER_POINTS = 50;
/** Intel at least this tight is worth a shell now rather than a cloud for later. */
const SURE_TARGET_RADIUS_METERS = 12;

/**
 * Balanced Chaff: when the turn holds no sure target and the Battery is not under a cloud, the
 * Howitzer hangs one over the guns, and the MLRS fires from inside it (or reloads) on the other
 * Command Pip. For the next two turns both guns shoot and Scoot under the cloud.
 */
const CHAFF_SCREENER = createShootAndScoot({
  name: 'chaff-screener',
  description:
    'Balanced Chaff: shoot-and-scoot that hangs a cloud over its guns when it has no tight target, fires or reloads the MLRS under it, and keeps its Scoots inside.',
  destinationBonus: (view, unit, at) =>
    ((readRadarMasking(view, unit.id, at)?.totalMultiplier ?? 1) - 1) * COVER_POINTS,
  interject(view, done, setup) {
    if (done.length === 0) {
      const target = collectTargets(view)[0];
      if (target && target.radiusMeters <= SURE_TARGET_RADIUS_METERS) return null;
      return livingGuns(view).some((u) => isExposed(u)) ? chooseChaff(view, setup) : null;
    }
    if (!firedChaff(done)) return null;
    if (done.length > 1) {
      const exposed = view.remainingCommandPips >= 1 ? livingGuns(view).find(isExposed) : undefined;
      return scoot(view, exposed, setup) ?? END_TURN;
    }
    const shot = chooseShot(view, setup.rng, setup.windCompensation);
    if (shot) return { type: 'fire', unitId: shot.unit.id, aim: shot.aim };
    return reloadWithSparePip(view) ?? scoot(view, livingGuns(view).find(isExposed), setup) ?? END_TURN;
  },
});

export const CHAFF_BALANCED_BOTS: readonly PlaytestBot[] = [CHAFF_SCREENER];

/** Sits under its own clouds and fires with everything. Tests that Chaff does not replace the Scoot. */
const chaffCamper: PlaytestBot = {
  name: 'chaff-camper',
  description:
    'Exploit bot: hangs a cloud over its guns as soon as none is up, then never Scoots and fires or reloads with every other Command Pip.',
  start: (setup) => ({
    nextCommand(view) {
      const chaff = chooseChaff(view, setup);
      if (chaff) return chaff;
      const shot = chooseShot(view, setup.rng, setup.windCompensation);
      if (shot) return { type: 'fire', unitId: shot.unit.id, aim: shot.aim };
      return reloadWithSparePip(view) ?? END_TURN;
    },
  }),
};

/** How wide around the middle of an enemy cloud `cloud-chaser` searches. */
const CLOUD_SEARCH_RADIUS_METERS = 18;

export const CHAFF_EXPLOIT_BOTS: readonly PlaytestBot[] = [
  chaffCamper,
  createShootAndScoot({
    name: 'chaff-opener',
    description:
      'Exploit bot: shoot-and-scoot that spends its Chaff in the first turns, whatever it knows, to see whether a free head start of cover decides matches.',
    interject(view, done, setup) {
      return done.length === 0 ? chooseChaff(view, setup) : null;
    },
  }),
  createShootAndScoot({
    name: 'cloud-chaser',
    description:
      'Exploit bot: shoot-and-scoot that shells the middle of an enemy Chaff Cloud ahead of all but fresh Impact Contacts, to see whether a cloud gives away the guns under it.',
    rankTargets(view) {
      const targets = collectTargets(view);
      const clouds = view.chaffClouds
        .filter((c) => c.side !== view.viewerSide)
        .map(
          (c): TargetCandidate => ({
            center: { x: c.center.x, z: c.center.z },
            radiusMeters: CLOUD_SEARCH_RADIUS_METERS,
            createdOnTurn: c.createdOnTurn,
            rank: 1,
            isEm: false,
          }),
        );
      const sure = targets.filter((t) => t.rank === 0 && t.createdOnTurn >= view.turnNumber - 1);
      return [...sure, ...clouds, ...targets.filter((t) => !sure.includes(t))];
    },
  }),
];
