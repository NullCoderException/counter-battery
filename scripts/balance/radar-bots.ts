/**
 * The Radar Truck bots of issue #112. Registered in `bots.ts`, which documents the interface and
 * the rules for bots. All of them play `shoot-and-scoot` (`pip-bots.ts`) around the truck,
 * which itself never Overclocks.
 */

import { hasRadar, type FactionView, type TurnCommand } from '../../src/contracts/sim';
import type { PlaytestBot } from './bots';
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

/**
 * Balanced use of the radar. An Overclock takes the Command Pip that would get the shooter clear, so
 * this bot makes one only after a Howitzer shot from a new position: that zone is wide, and one more
 * turn inside it costs little. After an MLRS Salvo, or from a spot the enemy has a Lock on, it scoots.
 * It stops when its truck's own EM Origin Zone would tighten a second time.
 */
const RADAR_OPERATOR = createShootAndScoot({
  name: 'radar-operator',
  description:
    'Balanced radar play: shoot-and-scoot that Overclocks instead of the Scoot after a Howitzer shot from a new position, at most twice from one truck position.',
  interject(view, done, setup) {
    const last = done.at(-1);
    const shot = done.find((c) => c.type === 'fire');
    if (last?.type === 'overclock_radar' && shot) {
      return scoot(view, view.friendlyUnits.find((u) => u.id === shot.unitId), setup) ?? END_TURN;
    }
    if (last?.type !== 'fire') return null;
    const shooter = view.friendlyUnits.find((u) => u.id === last.unitId);
    const truck = truckOf(view);
    if (shooter?.unitClass !== 'howitzer' || shooter.counterBatteryLockLevel > 1) return null;
    if (!truck || (isExposed(truck) && truck.counterBatteryLockLevel > 1)) return null;
    return overclock(view);
  },
});

/** The scooting profile itself, under the name the radar comparisons use. */
const DARK_RADAR = createShootAndScoot({
  name: 'dark-radar',
  description: 'shoot-and-scoot by another name: it never Overclocks. The control for the radar bots.',
});

export const RADAR_BALANCED_BOTS: readonly PlaytestBot[] = [RADAR_OPERATOR, DARK_RADAR];

export const RADAR_EXPLOIT_BOTS: readonly PlaytestBot[] = [
  createShootAndScoot({
    name: 'overclock-spammer',
    description:
      'Exploit bot: Overclocks every turn while its Radar Truck lives and spends the other Command Pip on a shot, or on a reload when nothing is loaded.',
    interject(view, done) {
      if (!truckOf(view)) return null;
      if (done.length === 0) return overclock(view);
      return done.some((c) => c.type === 'fire')
        ? view.remainingCommandPips >= 1
          ? null
          : END_TURN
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
