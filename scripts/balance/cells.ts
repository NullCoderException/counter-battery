/** Plays the cells of `targets.ts` in slices, so that `check.ts` can spread them over threads. */

import { findBot, makeBotProfile } from './bots';
import { duelLegs, runDuel, summarizeDuels, type DuelRecord, type DuelSummary } from './duel';
import { runMatch, summarize, type CellSummary, type MatchRecord } from './harness';
import { applyRulesetOverrides, type RulesetOverrides } from './rulesets';
import { MAX_ROUNDS, type Cell } from './targets';

/** Consecutive seeds of one cell. */
export interface Slice {
  readonly cell: Cell;
  readonly firstSeed: number;
  readonly seeds: number;
}

export type SliceRecords =
  | { readonly kind: 'bot'; readonly records: readonly MatchRecord[] }
  | { readonly kind: 'duel'; readonly records: readonly DuelRecord[] };

export type CellResult =
  | { readonly kind: 'bot'; readonly summary: CellSummary; readonly records: readonly MatchRecord[] }
  | { readonly kind: 'duel'; readonly summary: DuelSummary; readonly records: readonly DuelRecord[] };

const profileOf = (bot: string) => makeBotProfile(findBot(bot), true);

export function playSlice(slice: Slice, overrides: RulesetOverrides): SliceRecords {
  const { cell } = slice;
  const seeds = Array.from({ length: slice.seeds }, (_, i) => slice.firstSeed + i);
  const restore = applyRulesetOverrides(overrides);
  try {
    if (cell.kind === 'bot') {
      const { difficulty } = cell;
      const profile = profileOf(cell.bot);
      return {
        kind: 'bot',
        records: seeds.map((seed) => runMatch({ seed, difficulty, profile, maxRounds: MAX_ROUNDS })),
      };
    }
    const legs = duelLegs(cell.matchup, true);
    return {
      kind: 'duel',
      records: seeds.flatMap((seed) =>
        legs.map((leg) => runDuel(cell.matchup, leg, seed, MAX_ROUNDS)),
      ),
    };
  } finally {
    restore();
  }
}

/** Joins the slices of one cell, given in seed order. */
export function summarizeCell(cell: Cell, slices: readonly SliceRecords[]): CellResult {
  if (cell.kind === 'bot') {
    const records = slices.flatMap((s) => (s.kind === 'bot' ? s.records : []));
    const summary = summarize(cell.difficulty, profileOf(cell.bot).name, records);
    return { kind: 'bot', summary, records };
  }
  const records = slices.flatMap((s) => (s.kind === 'duel' ? s.records : []));
  return { kind: 'duel', summary: summarizeDuels(cell.matchup, true, records), records };
}
