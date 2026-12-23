/**
 * The 2-Pip bots of issue #111: one balanced way to play Battery Command Pips, and three ways to
 * lean on them. Registered in `bots.ts`, which documents the interface and the rules for bots.
 *
 * They aim, pick targets and pick Scoot destinations exactly like the reference bots
 * (`player-bot.ts`). What differs is how each spends its Command Pips.
 */

import type { FactionView, FriendlyUnitView, TurnCommand } from '../../src/contracts/sim';
import type { ActionCommand, BotSetup, PlaytestBot } from './bots';
import {
  chooseScootDestination,
  chooseShot,
  orderedShooters,
  reloadWithSparePip,
} from './player-bot';

const END_TURN: TurnCommand = { type: 'end_turn' };

const living = (view: FactionView) => view.friendlyUnits.filter((u) => !u.destroyed);

function scoot(view: FactionView, unit: FriendlyUnitView | undefined, setup: BotSetup): TurnCommand | null {
  if (!unit || view.remainingCommandPips < 1) return null;
  const destination = chooseScootDestination(view, unit, setup.rng);
  return destination ? { type: 'move', unitId: unit.id, destination } : null;
}

/** A Unit still inside the Origin Zone its last Fire Action gave away. */
const isExposed = (unit: FriendlyUnitView) =>
  unit.lastFiredPosition !== null && !unit.lockResetCleared;

/**
 * Balanced 2-Pip play. Fires every turn it can, and spends the second Pip where it matters most:
 * - An MLRS that fired Scoots: its Origin Zone is tight.
 * - A Howitzer that fired Scoots too, unless an MLRS rack is empty and the Howitzer is at Lock
 *   Level 1 and undamaged. Its Origin Zone is then wide enough to risk a Manual Reload instead.
 * - With nothing loaded, it reloads and then Scoots a Unit that is still exposed.
 *
 * `fireMlrs` false is the `howitzer-only` variant: while a Howitzer lives, the MLRS never fires.
 */
function createShootAndScoot(name: string, description: string, fireMlrs: boolean): PlaytestBot {
  return {
    name,
    description,
    start: (setup) => ({
      nextCommand(view, done) {
        const last = done.at(-1);
        if (!last) {
          const howitzerAlive = living(view).some((u) => u.unitClass === 'howitzer');
          const shooters = orderedShooters(view).filter(
            (u) => fireMlrs || !howitzerAlive || u.unitClass !== 'mlrs',
          );
          const shot = chooseShot(view, setup.rng, setup.windCompensation, shooters);
          if (shot) return { type: 'fire', unitId: shot.unit.id, aim: shot.aim };
          return reloadWithSparePip(view) ?? scoot(view, living(view).find(isExposed), setup) ?? END_TURN;
        }
        if (last.type === 'fire') {
          const shooter = view.friendlyUnits.find((u) => u.id === last.unitId);
          const canRiskReload =
            fireMlrs &&
            shooter?.unitClass === 'howitzer' &&
            shooter.counterBatteryLockLevel === 1 &&
            shooter.hp === shooter.maxHp;
          const reload = canRiskReload ? reloadWithSparePip(view) : null;
          return reload ?? scoot(view, shooter, setup) ?? reloadWithSparePip(view) ?? END_TURN;
        }
        if (last.type === 'reload') {
          return scoot(view, living(view).find(isExposed), setup) ?? END_TURN;
        }
        return END_TURN;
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
      const mobile = living(view).filter((u) => !u.isPinned);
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
  return living(view).some((u) => !u.needsReload) ? null : reloadWithSparePip(view);
}

export const SHOOT_AND_SCOOT = createShootAndScoot(
  'shoot-and-scoot',
  'Balanced 2-Pip play: fires every turn it can, Scoots an MLRS after every Salvo, and has the Howitzer skip its Scoot for a Manual Reload only at Lock Level 1 and full HP.',
  true,
);

export const PIP_EXPLOIT_BOTS: readonly PlaytestBot[] = [
  doubleSalvoGreedy,
  createShootAndScoot(
    'howitzer-only',
    'Exploit bot: shoot-and-scoot that leaves its MLRS silent while a Howitzer lives, to see whether a Salvo is worth two Command Pips.',
    false,
  ),
  doubleScootKiter,
];
