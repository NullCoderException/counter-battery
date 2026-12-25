/**
 * The Command Pip bots of issue #111: one balanced way to play Battery Command Pips, and four ways to
 * lean on them. Registered in `bots.ts`, which documents the interface and the rules for bots.
 *
 * They aim, pick targets and pick Scoot destinations exactly like the reference bots
 * (`player-bot.ts`). What differs is how each spends its Command Pips.
 */

import {
  fireActionPipCost,
  isArmed,
  isChaff,
  type FactionView,
  type FriendlyUnitView,
  type TurnCommand,
  type Vec2,
} from '../../src/contracts/sim';
import type { ArmedUnitClass } from './match-log';
import type { ActionCommand, BotSetup, PlaytestBot } from './bots';
import {
  chooseScootDestination,
  chooseShot,
  collectTargets,
  orderedShooters,
  reloadWithSparePip,
  type TargetCandidate,
} from './player-bot';

export const END_TURN: TurnCommand = { type: 'end_turn' };

/** The living Units that can fire. The Radar Truck is the business of `radar-bots.ts`. */
export const livingGuns = (view: FactionView) =>
  view.friendlyUnits.filter((u) => !u.destroyed && isArmed(u.unitClass));

/** Bought Movement Budget (a Manual Reload brings one) reaches past the Unit's lock-reset ring. */
const canClearForFree = (unit: FriendlyUnitView) =>
  unit.remainingBudgetMeters >= unit.scootClearanceRadiusMeters;

export type DestinationBonus = (view: FactionView, unit: FriendlyUnitView, at: Vec2) => number;

export function scoot(
  view: FactionView,
  unit: FriendlyUnitView | undefined,
  setup: BotSetup,
  bonus?: DestinationBonus,
): TurnCommand | null {
  if (!unit || (view.remainingCommandPips < 1 && !canClearForFree(unit))) return null;
  const destination = chooseScootDestination(
    view,
    unit,
    setup.rng,
    bonus && ((at) => bonus(view, unit, at)),
  );
  return destination ? { type: 'move', unitId: unit.id, destination } : null;
}

/** A Unit still inside the Origin Zone its last Fire Action gave away. */
export const isExposed = (unit: FriendlyUnitView) =>
  unit.lastFiredPosition !== null && !unit.lockResetCleared;

/** The Howitzer answers intel this tight; a Salvo saturates anything wider. */
export const HOWITZER_TARGET_RADIUS_METERS = 12;

/**
 * Balanced play: one gun shoots and gets clear every turn.
 * - The best intel picks the gun: the Howitzer for a tight fix, the MLRS for a wide zone.
 * - A loaded gun fires, then Scoots on the next Pip. An empty MLRS reloads, fires, and gets clear
 *   on the Movement Budget that the Manual Reload brought.
 * - A Howitzer turn leaves a Pip over, which reloads an empty rack.
 * - A Chaff round that `interject` opened with takes that Pip: the turn goes on with the Howitzer,
 *   which can still fire and get clear, unless Chaff spends its Fire Action (before issue #136).
 *
 * The bots of `radar-bots.ts` play the same turn around their Radar Truck.
 */
export interface ShootAndScootVariant {
  readonly name: string;
  readonly description: string;
  /** Keeps to one class while it lives, whatever the intel: `howitzer-only` and `mlrs-only`. */
  readonly only?: ArmedUnitClass;
  /** Intel to shoot at, best first, instead of the freshest. */
  readonly rankTargets?: (view: FactionView) => readonly TargetCandidate[];
  /** What a Scoot destination is worth beyond getting clear, in points of `chooseScootDestination`. */
  readonly destinationBonus?: DestinationBonus;
  /** Asked before every order; a command replaces what the bot would do next, `null` leaves it be. */
  readonly interject?: (
    view: FactionView,
    done: readonly ActionCommand[],
    setup: BotSetup,
  ) => TurnCommand | null;
}

export const isChaffOrder = (command: ActionCommand) =>
  command.type === 'fire' && command.ordnanceType !== undefined && isChaff(command.ordnanceType);

/** Whether the Command Pips left pay for a shot of this gun, the Manual Reload before it included. */
const canStillFire = (view: FactionView, unit: FriendlyUnitView) =>
  !unit.fireActionSpent &&
  view.remainingCommandPips >= fireActionPipCost(unit.unitClass) + (unit.needsReload ? 1 : 0);

export function createShootAndScoot({
  name,
  description,
  only,
  rankTargets = collectTargets,
  destinationBonus,
  interject,
}: ShootAndScootVariant): PlaytestBot {
  return {
    name,
    description,
    start: (setup) => ({
      nextCommand(view, orders) {
        const instead = interject?.(view, orders, setup);
        if (instead) return instead;
        const done = orders.filter((c) => !isChaffOrder(c));
        const afterChaff = done.length < orders.length;
        const last = done.at(-1);
        if (last?.type === 'fire') {
          const shooter = view.friendlyUnits.find((u) => u.id === last.unitId);
          return scoot(view, shooter, setup, destinationBonus) ?? reloadWithSparePip(view) ?? END_TURN;
        }
        if (last && last.type !== 'reload' && last.type !== 'overclock_radar') {
          return reloadWithSparePip(view) ?? END_TURN;
        }
        if (view.remainingCommandPips < 1) return END_TURN;

        const targets = rankTargets(view);
        const target = targets[0];
        const suited =
          afterChaff || (target && target.radiusMeters <= HOWITZER_TARGET_RADIUS_METERS)
            ? 'howitzer'
            : 'mlrs';
        const units = afterChaff ? livingGuns(view).filter((u) => canStillFire(view, u)) : livingGuns(view);
        const gun =
          units.find((u) => u.id === last?.unitId) ??
          units.find((u) => u.unitClass === (only ?? suited)) ??
          units[0];
        if (!gun) return reloadWithSparePip(view) ?? END_TURN;
        if (gun.needsReload) return { type: 'reload', unitId: gun.id };

        const others = orderedShooters(view).filter((u) => u.id !== gun.id && gun.unitClass !== only);
        const shot = chooseShot(view, setup.rng, setup.windCompensation, [gun, ...others], targets);
        if (shot) return { type: 'fire', unitId: shot.unit.id, aim: shot.aim };
        return (
          (last ? null : reloadWithSparePip(view)) ??
          scoot(view, units.find(isExposed), setup, destinationBonus) ??
          END_TURN
        );
      },
    }),
  };
}

/**
 * Fires with everything that is loaded, every turn, and never Scoots. A Pip that cannot go on a
 * Fire Action goes on a Manual Reload, and a rack it has just reloaded fires in the same turn.
 */
const doubleSalvoGreedy: PlaytestBot = {
  name: 'double-salvo-greedy',
  description:
    'Exploit bot: Fire + Fire whenever two Units are loaded, else Fire + Reload or Reload + Fire. Never Scoots.',
  start: (setup) => ({
    nextCommand(view) {
      const shot = chooseShot(view, setup.rng, setup.windCompensation);
      if (shot) return { type: 'fire', unitId: shot.unit.id, aim: shot.aim };
      return reloadWithSparePip(view) ?? END_TURN;
    },
  }),
};

/**
 * Fires on every other turn and spends the turn between on `Scoot + Scoot`: the Unit that fired
 * last drives two Movement Budgets, or two Units drive one each when another is still exposed.
 */
const doubleScootKiter: PlaytestBot = {
  name: 'double-scoot-kiter',
  description:
    'Exploit bot: alternates Fire + Scoot with Scoot + Scoot turns, to see whether a Battery that keeps running can be caught.',
  start: (setup) => {
    let firedLastTurn = false;
    let lastShooterId: string | null = null;
    const kite = (view: FactionView, done: readonly ActionCommand[]): TurnCommand => {
      const moved = new Set(done.map((c) => c.unitId));
      const mobile = livingGuns(view).filter((u) => !u.isPinned);
      // First leg: the Unit that fired last. Second leg: another exposed Unit, else the same one.
      const next =
        mobile.find((u) => u.id === lastShooterId && !moved.has(u.id)) ??
        mobile.find((u) => isExposed(u) && !moved.has(u.id)) ??
        mobile.find((u) => u.id === lastShooterId) ??
        mobile[0];
      return scoot(view, next, setup) ?? END_TURN;
    };
    return {
      nextCommand(view, done) {
        const last = done.at(-1);
        if (!last) {
          if (firedLastTurn) {
            firedLastTurn = false;
            return reloadIfNothingLoaded(view) ?? kite(view, done);
          }
          const shot = chooseShot(view, setup.rng, setup.windCompensation);
          if (shot) {
            firedLastTurn = true;
            lastShooterId = shot.unit.id;
            return { type: 'fire', unitId: shot.unit.id, aim: shot.aim };
          }
          return reloadWithSparePip(view) ?? kite(view, done);
        }
        if (last.type === 'fire') {
          return scoot(view, view.friendlyUnits.find((u) => u.id === last.unitId), setup) ?? END_TURN;
        }
        // A kiting turn, or a reload: every Pip that is left goes on a Scoot.
        return view.remainingCommandPips >= 1 && done.length < 4 ? kite(view, done) : END_TURN;
      },
    };
  },
};

/** A Battery with nothing loaded has to reload on its kiting turn, or it never fires again. */
function reloadIfNothingLoaded(view: FactionView): TurnCommand | null {
  return livingGuns(view).some((u) => !u.needsReload) ? null : reloadWithSparePip(view);
}

export const SHOOT_AND_SCOOT = createShootAndScoot({
  name: 'shoot-and-scoot',
  description:
    'Balanced play: picks the Howitzer for a tight fix and the MLRS for a wide zone, reloads it first when it is empty, fires, and gets clear every turn.',
});

export const PIP_EXPLOIT_BOTS: readonly PlaytestBot[] = [
  doubleSalvoGreedy,
  createShootAndScoot({
    name: 'howitzer-only',
    description:
      'Exploit bot: shoot-and-scoot that leaves its MLRS silent while a Howitzer lives, to see whether a Salvo is worth its Manual Reload.',
    only: 'howitzer',
  }),
  createShootAndScoot({
    name: 'mlrs-only',
    description:
      'Exploit bot: shoot-and-scoot that leaves its Howitzer silent while an MLRS lives, to see whether the free Scoot of a Manual Reload makes the Howitzer pointless.',
    only: 'mlrs',
  }),
  doubleScootKiter,
];
