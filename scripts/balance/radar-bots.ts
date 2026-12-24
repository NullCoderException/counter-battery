/**
 * The Radar Truck bots of issue #112. Registered in `bots.ts`, which documents the interface and
 * the rules for bots. All of them play `shoot-and-scoot` (`pip-bots.ts`) around the truck.
 */

import { hasRadar, type FactionView, type TurnCommand } from '../../src/contracts/sim';
import type { ActionCommand, BotSetup, PlaytestBot } from './bots';
import { createShootAndScoot, END_TURN, isExposed, livingGuns, scoot } from './pip-bots';
import { collectTargets, reloadWithSparePip } from './player-bot';

const truckOf = (view: FactionView) =>
  view.friendlyUnits.find((u) => hasRadar(u.unitClass) && !u.destroyed);

function overclock(view: FactionView): TurnCommand | null {
  const truck = truckOf(view);
  if (!truck || truck.overclocked || view.remainingCommandPips < 1) return null;
  return { type: 'overclock_radar', unitId: truck.id };
}

const enemyOverclocked = (view: FactionView) =>
  view.intel.originZones.some((z) => hasRadar(z.unitClass) && z.ageTurns === 0);

/** policy experiments */
function operate(view: FactionView, done: readonly ActionCommand[], _s: BotSetup): TurnCommand | null {
  const last = done.at(-1);
  if (!last || last.type !== 'fire') return null;
  const shooter = view.friendlyUnits.find((u) => u.id === last.unitId)!;
  const truck = truckOf(view);
  if (!truck) return null;
  const t = ((globalThis as any).POL ?? '').split(',');
  if (t.includes('how') && shooter.unitClass !== 'howitzer') return null;
  if (t.includes('l1') && shooter.counterBatteryLockLevel !== 1) return null;
  if (t.includes('clr') && isExposed(truck)) return null;
  if (t.includes('l2t') && isExposed(truck) && truck.counterBatteryLockLevel > 1) return null;
  if (t.includes('ehow') && !view.opposingUnits.some((u) => u.unitClass === 'howitzer' && u.visibility === 'hidden')) return null;
  if (t.includes('safe') && enemyOverclocked(view)) return null;
  if (t.includes('full') && shooter.hp < shooter.maxHp) return null;
  return overclock(view);
}

export const RADAR_OPERATOR: PlaytestBot = createShootAndScoot({
  name: 'radar-operator',
  description: 'experiment',
  interject: operate,
});

export const RADAR_EXPLOIT_BOTS: readonly PlaytestBot[] = [
  createShootAndScoot({
    name: 'overclock-spammer',
    description:
      'Exploit bot: Overclocks every turn while its Radar Truck lives and spends the other Command Pip on a shot, or on a reload when nothing is loaded.',
    interject(view, done) {
      if (!truckOf(view)) return null;
      if (done.length === 0) return overclock(view);
      return done.at(-1)?.type === 'fire'
        ? END_TURN
        : livingGuns(view).some((u) => !u.needsReload)
          ? null
          : (reloadWithSparePip(view) ?? END_TURN);
    },
  }),
  createShootAndScoot({
    name: 'overclock-waiter',
    description:
      'Exploit bot: shoot-and-scoot that holds fire on every turn the enemy radar is Overclocked, and reloads or gets clear instead. Tests whether the announcement makes dead turns pay.',
    interject(view, done, setup) {
      if (!enemyOverclocked(view)) return null;
      const moved = new Set(done.filter((c) => c.type === 'move').map((c) => c.unitId));
      return (
        reloadWithSparePip(view) ??
        scoot(view, livingGuns(view).find((u) => isExposed(u) && !moved.has(u.id)), setup) ??
        END_TURN
      );
    },
  }),
  createShootAndScoot({
    name: 'dish-hunter',
    description:
      'Exploit bot: shoot-and-scoot that shoots at an EM Origin Zone whenever it holds one, to see whether killing the Radar Truck first wins.',
    rankTargets(view) {
      const targets = collectTargets(view);
      return [...targets.filter((t) => t.isEm), ...targets.filter((t) => !t.isEm)];
    },
  }),
];
