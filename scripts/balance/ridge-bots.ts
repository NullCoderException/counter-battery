/**
 * The Radar Masking bots of issue #106. Registered in `bots.ts`, which documents the interface and
 * the rules for bots.
 */

import type { FactionView, FriendlyUnitView, Vec2 } from '../../src/contracts/sim';
import { readRadarMasking } from '../../src/sim';
import type { PlaytestBot } from './bots';
import { createShootAndScoot, END_TURN, livingGuns, scoot } from './pip-bots';
import { chooseShot, reloadWithSparePip } from './player-bot';

const maskingAt = (view: FactionView, unit: FriendlyUnitView, at?: Vec2) =>
  readRadarMasking(view, unit.id, at)?.multiplier ?? 1;

/** Points per 1.0 of masking multiplier: the best cover outweighs open ground, not a sibling close by. */
const COVER_POINTS = 50;

/**
 * Balanced use of cover: the scooting profile that also reads the HUD's cover preview. It is
 * `shoot-and-scoot` in everything but where it drives.
 */
const COVER_SEEKER = createShootAndScoot({
  name: 'cover-seeker',
  description:
    'Balanced use of Radar Masking: shoot-and-scoot that Scoots to the best masked ground in reach.',
  destinationBonus: (view, unit, at) => (maskingAt(view, unit, at) - 1) * COVER_POINTS,
});

export const RIDGE_BALANCED_BOTS: readonly PlaytestBot[] = [COVER_SEEKER];

/** Good enough to stop looking: what the HUD calls `Masked`. */
const CAMP_COVER = 'masked';

/**
 * Drives each gun behind a ridge once and then stays, firing with everything. Tests that the
 * Counter-Battery Lock still beats a camper whom the terrain hides.
 */
const ridgeCamper: PlaytestBot = {
  name: 'ridge-camper',
  description:
    'Exploit bot: takes a masked position with each gun, then never leaves it and fires or reloads with every Command Pip.',
  start: (setup) => {
    const settled = new Set<string>();
    return {
      nextCommand(view, done) {
        const roaming = livingGuns(view).find(
          (u) => !settled.has(u.id) && readRadarMasking(view, u.id)?.cover !== CAMP_COVER,
        );
        // One Scoot a turn towards cover, so that it keeps shooting on the way there.
        if (roaming && !done.some((c) => c.type === 'move')) {
          const here = maskingAt(view, roaming);
          const order = scoot(view, roaming, setup, (v, u, at) => maskingAt(v, u, at) * 200);
          if (order?.type === 'move' && maskingAt(view, roaming, order.destination) > here + 0.05) {
            return order;
          }
          settled.add(roaming.id);
        }
        const shot = chooseShot(view, setup.rng, setup.windCompensation);
        if (shot) return { type: 'fire', unitId: shot.unit.id, aim: shot.aim };
        return reloadWithSparePip(view) ?? END_TURN;
      },
    };
  },
};

export const RIDGE_EXPLOIT_BOTS: readonly PlaytestBot[] = [ridgeCamper];
