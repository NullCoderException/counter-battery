/**
 * Named playtest bots for the balance harness (issue #121).
 *
 * To add one, for example an exploit bot that ships with a new mechanic:
 * 1. Write a `PlaytestBot`. `start` runs once per match and returns that match's session, so
 *    anything the bot remembers between turns lives in the closure. `nextCommand` is called
 *    until it returns `end_turn` or the match ends, each time with the bot's current
 *    `FactionView` and the commands already accepted this turn.
 * 2. Add it to `BOTS`. `npm run balance -- --bot <name>` then plays it.
 *
 * Rules for bots:
 * - Decide only from the `FactionView` and the public `src/sim` queries, so the bot plays under
 *   the same Fog of War as a human (ADR-0001).
 * - Take every random choice from the given `rng`, or runs stop being reproducible.
 * - Return legal commands. A rejected one ends the bot's turn and is counted on stderr after the
 *   cell. More than a stray one means the bot is broken and its strategy looks weaker than it is.
 *
 * `never-scoot`, `always-scoot` and `half-scoot` are the fixed reference that every balance
 * report is compared against. Do not change how they play; register a new bot instead. (Issue
 * #111 had to teach them the Manual Reload, since without it an MLRS fires once per match. It
 * changed nothing else: see `player-bot.ts`.)
 */

import type {
  FactionSide,
  FactionView,
  MatchEngine,
  TurnCommand,
} from '../../src/contracts/sim';
import type { SideActor } from './match-log';
import { CHAFF_BALANCED_BOTS, CHAFF_EXPLOIT_BOTS } from './chaff-bots';
import { PIP_EXPLOIT_BOTS, SHOOT_AND_SCOOT } from './pip-bots';
import { RADAR_BALANCED_BOTS, RADAR_EXPLOIT_BOTS } from './radar-bots';
import { RIDGE_BALANCED_BOTS, RIDGE_EXPLOIT_BOTS } from './ridge-bots';
import { createScootBot, SCOOT_POLICIES, type ScootPolicy } from './player-bot';
import type { Rng } from './rng';

export type ActionCommand = Exclude<TurnCommand, { readonly type: 'end_turn' }>;

export interface BotSession {
  /** `done` holds the commands accepted so far this turn, oldest first. */
  nextCommand(view: FactionView, done: readonly ActionCommand[]): TurnCommand;
}

export interface BotSetup {
  readonly side: FactionSide;
  readonly rng: Rng;
  /** Fraction of the current wind the bot should correct for when aiming (0 = ignores wind). */
  readonly windCompensation: number;
}

export interface PlaytestBot {
  /** Stable kebab-case name used by `--bot` and in reports. */
  readonly name: string;
  readonly description: string;
  start(setup: BotSetup): BotSession;
}

/** The fixed reference bots, in the order the default grid plays them. */
export const REFERENCE_BOTS: readonly PlaytestBot[] = SCOOT_POLICIES.map(createScootBot);

/**
 * Bots that play a mechanic the way it is meant to be played. They are reported beside the
 * reference bots and, unlike exploit bots, are not held to "no better than the scooter".
 */
export const BALANCED_BOTS: readonly PlaytestBot[] = [
  SHOOT_AND_SCOOT,
  ...RADAR_BALANCED_BOTS,
  ...RIDGE_BALANCED_BOTS,
  ...CHAFF_BALANCED_BOTS,
];

/** Every registered bot. Exploit bots go last. */
export const BOTS: readonly PlaytestBot[] = [
  ...REFERENCE_BOTS,
  ...BALANCED_BOTS,
  ...PIP_EXPLOIT_BOTS,
  ...RADAR_EXPLOIT_BOTS,
  ...RIDGE_EXPLOIT_BOTS,
  ...CHAFF_EXPLOIT_BOTS,
];

export function findBot(name: string): PlaytestBot {
  const bot = BOTS.find((b) => b.name === name);
  if (!bot) {
    throw new Error(`Unknown bot '${name}' (registered: ${BOTS.map((b) => b.name).join(', ')}).`);
  }
  return bot;
}

/** A bot plus how well it reads the wind: one row group of a `bot-vs-ai` report. */
export interface PlayerProfile {
  /** Stable label used in reports, e.g. `always-scoot+wind`. */
  readonly name: string;
  readonly bot: PlaytestBot;
  readonly windCompensation: number;
}

/** Wind correction used by the `+wind` profiles; matches the Standard AI's 0.85 factor. */
export const PLAYER_WIND_COMPENSATION = 0.85;

export function makeBotProfile(bot: PlaytestBot, windCompensated: boolean): PlayerProfile {
  return {
    name: `${bot.name}${windCompensated ? '+wind' : ''}`,
    bot,
    windCompensation: windCompensated ? PLAYER_WIND_COMPENSATION : 0,
  };
}

export function makeProfile(scoot: ScootPolicy, windCompensated: boolean): PlayerProfile {
  return makeBotProfile(findBot(`${scoot}-scoot`), windCompensated);
}

/** More accepted commands than any legal turn needs: only a bot that never ends its turn gets here. */
const MAX_COMMANDS_PER_TURN = 50;

/** Seats a profile's bot on one side of one match. */
export function createBotActor(profile: PlayerProfile, side: FactionSide, rng: Rng): SideActor {
  const session = profile.bot.start({ side, rng, windCompensation: profile.windCompensation });
  return {
    playTurn(engine: MatchEngine): null {
      let view = engine.getFactionView(side);
      const done: ActionCommand[] = [];
      while (engine.isMatchOver() === null) {
        const command = session.nextCommand(view, done);
        const result = engine.dispatch(side, command);
        if (command.type === 'end_turn') break;
        if (!result.ok) {
          engine.dispatch(side, { type: 'end_turn' });
          break;
        }
        done.push(command);
        if (done.length > MAX_COMMANDS_PER_TURN) {
          throw new Error(`Bot '${profile.bot.name}' never ends its turn (seed ${view.seed}).`);
        }
        view = result.view;
      }
      return null;
    },
  };
}
