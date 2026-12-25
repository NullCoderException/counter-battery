/**
 * Balance targets (issue #122): the shape the game is meant to keep, checked on every pull request
 * by `npm run balance:check` and every night on other seeds.
 *
 * **Changing a number here is a reviewed diff. The owner accepts it by merging the PR.** A ticket
 * that means to move a number changes it here in the same PR, and says so in the PR body.
 *
 * Each target has up to two ranges:
 * - `band` is the gate. Outside it, the check fails.
 * - `goal` is where the owner wants the number, when the band is not that already. It is printed
 *   and never fails the check. A ticket that reaches a goal should tighten the band to it.
 *
 * The two differ where the game misses the goal today, or sits so close to its edge that any change
 * that reshuffles the match PRNG could cross it by luck. Such a band is a "no regression" band: the
 * baseline plus room for the cell's seed noise.
 *
 * See `docs/balance/README.md` for how the bands were sized.
 */

import type { DifficultyPreset } from '../../src/contracts/sim';
import { BALANCED_BOTS, BOTS, REFERENCE_BOTS, type PlaytestBot } from './bots';
import type { Matchup } from './duel';

interface CellBase {
  /** Seeds played by the pull-request gate. A mirror plays each twice, any other matchup four times. */
  readonly seeds: number;
}

export interface BotCell extends CellBase {
  readonly kind: 'bot';
  readonly difficulty: DifficultyPreset;
  /** Registered bot name. Gate cells always correct for wind (the `+wind` profiles). */
  readonly bot: string;
}

/** Always played with sides swapped. */
export interface DuelCell extends CellBase {
  readonly kind: 'duel';
  readonly matchup: Matchup;
}

export type Cell = BotCell | DuelCell;

export type Metric =
  | 'win rate'
  | 'North win rate'
  | 'opening side win rate'
  | 'median rounds'
  | 'median quiet run'
  | 'p90 quiet run'
  | 'no-fire turns'
  | 'median first blood'
  | 'p90 first blood'
  | 'median endgame drag'
  | 'p90 endgame drag';

/** Inclusive on both ends. Rates are fractions, everything else is in rounds. */
export interface Range {
  readonly min?: number;
  readonly max?: number;
}

export interface Target {
  /** Key of the cell in the cell list it is checked with. */
  readonly cell: string;
  readonly metric: Metric;
  readonly band: Range;
  readonly goal?: Range;
  /** The band's `max` is the same metric in this cell plus `slack`, instead of a fixed number. */
  readonly noBetterThan?: { readonly cell: string; readonly slack: number };
}

/**
 * The scooting profile: the balanced way to play that the scripted targets are about. It was the
 * `always-scoot` reference bot until a Manual Reload came with a free Scoot (#111), which that bot
 * never uses. The reference bots stay as they are and are played in the nightly run.
 */
const SCOOTER = 'shoot-and-scoot';

const scooter = (difficulty: DifficultyPreset, seeds: number): BotCell => ({
  kind: 'bot',
  difficulty,
  bot: SCOOTER,
  seeds,
});
const duel = (a: DifficultyPreset, b: DifficultyPreset, seeds: number): DuelCell => ({
  kind: 'duel',
  matchup: { a, b },
  seeds,
});

/** Few, because every registered bot adds to the gate's run time. The slack below allows for it. */
const EXPLOIT_BOT_SEEDS = 200;

/**
 * These play level with the scooting profile, so on 200 seeds luck alone can carry them past the
 * slack. The Chaff bots joined with issue #136: `docs/balance/stronger-chaff-2026-12.md`.
 */
const LEVEL_BOTS = ['howitzer-only', 'mlrs-only', 'chaff-opener', 'chaff-spare-pip'] as const;
const LEVEL_BOT_SEEDS = 600;

/** Seats every exploit bot (neither reference nor balanced), so registering one is all it takes to gate it. */
export function exploitCells(bots: readonly PlaytestBot[]): Record<string, BotCell> {
  return Object.fromEntries(
    bots
      .filter((bot) => !REFERENCE_BOTS.includes(bot) && !BALANCED_BOTS.includes(bot))
      .map((bot) => [
        `Standard, ${bot.name}`,
        { kind: 'bot', difficulty: 'standard', bot: bot.name, seeds: EXPLOIT_BOT_SEEDS },
      ]),
  );
}

export function exploitTargets(bots: readonly PlaytestBot[]): Target[] {
  return Object.keys(exploitCells(bots)).map((cell) => ({
    cell,
    metric: 'win rate',
    band: {},
    noBetterThan: { cell: 'Standard, scooter', slack: 0.07 },
  }));
}

/** Every cell a target reads. Seed counts are justified in `docs/balance/README.md`. */
export const TARGET_CELLS: Readonly<Record<string, Cell>> = {
  'Recruit, scooter': scooter('recruit', 400),
  'Standard, scooter': scooter('standard', 800),
  'Veteran, scooter': scooter('veteran', 400),
  'Recruit, never-scoot': { kind: 'bot', difficulty: 'recruit', bot: 'never-scoot', seeds: 400 },
  'Recruit mirror': duel('recruit', 'recruit', 200),
  'Standard mirror': duel('standard', 'standard', 200),
  'Veteran mirror': duel('veteran', 'veteran', 400),
  'Standard vs Recruit': duel('standard', 'recruit', 80),
  'Veteran vs Standard': duel('veteran', 'standard', 80),
  ...exploitCells(BOTS),
  ...Object.fromEntries(
    LEVEL_BOTS.map((bot): [string, BotCell] => [
      `Standard, ${bot}`,
      { kind: 'bot', difficulty: 'standard', bot, seeds: LEVEL_BOT_SEEDS },
    ]),
  ),
};

/** The rest of the grid: no target reads it, but the nightly report shows it. */
export const NIGHTLY_EXTRA_CELLS: Readonly<Record<string, Cell>> = {
  ...Object.fromEntries(
    (['recruit', 'standard', 'veteran'] as const).flatMap((difficulty) =>
      REFERENCE_BOTS.filter(
        (bot) => bot.name !== SCOOTER && !(difficulty === 'recruit' && bot.name === 'never-scoot'),
      ).map((bot) => [
        `${difficulty}, ${bot.name}`,
        { kind: 'bot', difficulty, bot: bot.name, seeds: 100 } satisfies BotCell,
      ]),
    ),
  ),
  'Veteran vs Recruit': duel('veteran', 'recruit', 80),
};

/** The mirrors are fair when neither the end of the Battlefield nor going first decides them. */
const mirrorTargets = (cell: string): Target[] =>
  (['North win rate', 'opening side win rate'] as const).map((metric) => ({
    cell,
    metric,
    band: { min: 0.42, max: 0.58 },
    goal: { min: 0.45, max: 0.55 },
  }));

export const TARGETS: readonly Target[] = [
  // Win rates of the scooting profile (#75). Command Pips (#111) brought Standard inside its goal.
  { cell: 'Recruit, scooter', metric: 'win rate', band: { min: 0.6 } },
  {
    cell: 'Standard, scooter',
    metric: 'win rate',
    band: { min: 0.35, max: 0.45 },
  },
  { cell: 'Veteran, scooter', metric: 'win rate', band: { max: 0.25 } },
  // Sitting still has to lose more often than not even on Recruit (#111). It won 37% in v1.
  { cell: 'Recruit, never-scoot', metric: 'win rate', band: { max: 0.35 } },

  // Pacing on Standard: match length (#73), quiet runs (#119), first blood and endgame drag (#121).
  { cell: 'Standard, scooter', metric: 'median rounds', band: { min: 15, max: 25 } },
  { cell: 'Standard, scooter', metric: 'median quiet run', band: { max: 5 }, goal: { max: 3 } },
  { cell: 'Standard, scooter', metric: 'p90 quiet run', band: { max: 11 } },
  { cell: 'Standard, scooter', metric: 'no-fire turns', band: { max: 0.12 } },
  { cell: 'Standard, scooter', metric: 'median first blood', band: { max: 3 } },
  { cell: 'Standard, scooter', metric: 'p90 first blood', band: { max: 6 } },
  { cell: 'Standard, scooter', metric: 'median endgame drag', band: { max: 16 } },
  { cell: 'Standard, scooter', metric: 'p90 endgame drag', band: { max: 42 } },

  // The other two difficulties only have to stay as they were in the #119 baseline.
  { cell: 'Recruit, scooter', metric: 'median quiet run', band: { max: 5 } },
  { cell: 'Recruit, scooter', metric: 'p90 quiet run', band: { max: 12 } },
  { cell: 'Recruit, scooter', metric: 'no-fire turns', band: { max: 0.12 } },
  { cell: 'Veteran, scooter', metric: 'median quiet run', band: { max: 5 } },
  { cell: 'Veteran, scooter', metric: 'p90 quiet run', band: { max: 12 } },
  { cell: 'Veteran, scooter', metric: 'no-fire turns', band: { max: 0.12 } },

  // AI against AI (#121).
  ...mirrorTargets('Recruit mirror'),
  ...mirrorTargets('Standard mirror'),
  ...mirrorTargets('Veteran mirror'),
  { cell: 'Standard vs Recruit', metric: 'win rate', band: { min: 0.6 } },
  { cell: 'Veteran vs Standard', metric: 'win rate', band: { min: 0.6 } },

  ...exploitTargets(BOTS),
];

export interface SeedSet {
  readonly firstSeed: number;
  /** Multiplies every cell's seed count. */
  readonly scale: number;
}

/**
 * The gate plays the seeds of the December 2026 baselines. The nightly run plays four times as
 * many that the gate never sees, so a change tuned until the gate passes still has to hold there.
 */
export const SEED_SETS = {
  gate: { firstSeed: 21, scale: 1 },
  nightly: { firstSeed: 100_001, scale: 4 },
} as const satisfies Record<string, SeedSet>;

/** Matches still undecided after this many rounds count as unfinished. */
export const MAX_ROUNDS = 150;
