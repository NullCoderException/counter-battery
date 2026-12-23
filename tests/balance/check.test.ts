import { describe, expect, it } from 'vitest';
import { BOTS, findBot, REFERENCE_BOTS, type PlaytestBot } from '../../scripts/balance/bots';
import { playSlice, summarizeCell, type CellResult } from '../../scripts/balance/cells';
import {
  formatReport,
  formatVerdicts,
  judge,
  parseCheckArgs,
  sliceCell,
} from '../../scripts/balance/check';
import {
  exploitCells,
  exploitTargets,
  NIGHTLY_EXTRA_CELLS,
  SEED_SETS,
  TARGET_CELLS,
  TARGETS,
  type BotCell,
  type Target,
} from '../../scripts/balance/targets';

const CELL: BotCell = { kind: 'bot', difficulty: 'standard', bot: 'always-scoot', seeds: 4 };
const PLAYED = summarizeCell(CELL, [playSlice({ cell: CELL, firstSeed: 21, seeds: 1 }, {})]);

/** A real one-match result with the numbers under test swapped in. */
function resultWith(summary: { winRate?: number; medianRounds?: number | null }): CellResult {
  if (PLAYED.kind !== 'bot') throw new Error('expected a bot cell');
  return { ...PLAYED, summary: { ...PLAYED.summary, ...summary } };
}

const winRate = (band: Target['band'], extra: Partial<Target> = {}): Target => ({
  cell: 'c',
  metric: 'win rate',
  band,
  ...extra,
});

describe('balance targets (issue #122)', () => {
  it('only names cells that exist, and only cells that a target reads', () => {
    const read = TARGETS.flatMap((t) => [t.cell, ...(t.noBetterThan ? [t.noBetterThan.cell] : [])]);
    expect(new Set(read)).toEqual(new Set(Object.keys(TARGET_CELLS)));
    expect(Object.keys(NIGHTLY_EXTRA_CELLS).filter((name) => name in TARGET_CELLS)).toEqual([]);
  });

  it('keeps every goal inside its band, so that reaching the goal always passes', () => {
    for (const { band, goal } of TARGETS) {
      if (!goal) continue;
      expect(goal.min ?? -Infinity).toBeGreaterThanOrEqual(band.min ?? -Infinity);
      expect(goal.max ?? Infinity).toBeLessThanOrEqual(band.max ?? Infinity);
    }
  });

  it('never plays a gate seed at night', () => {
    const { gate, nightly } = SEED_SETS;
    const most = Math.max(...Object.values(TARGET_CELLS).map((c) => c.seeds));
    expect(gate.firstSeed + most * gate.scale).toBeLessThanOrEqual(nightly.firstSeed);
    expect(nightly.scale).toBeGreaterThan(gate.scale);
  });

  it('gates a bot as soon as it is registered', () => {
    const exploit: PlaytestBot = { ...findBot('never-scoot'), name: 'camper' };
    expect(exploitTargets(REFERENCE_BOTS)).toEqual([]);
    expect(Object.values(exploitCells([...BOTS, exploit])).at(-1)).toMatchObject({ bot: 'camper' });
    expect(exploitTargets([...BOTS, exploit]).at(-1)).toMatchObject({
      cell: 'Standard, camper',
      metric: 'win rate',
      noBetterThan: { cell: 'Standard, scooter' },
    });
  });
});

describe('judging (issue #122)', () => {
  const judgeOne = (target: Target, result: CellResult) => judge([target], new Map([['c', result]]))[0]!;

  it('passes on the edge of a band and fails past it', () => {
    const band = { min: 0.35, max: 0.45 };
    expect(judgeOne(winRate(band), resultWith({ winRate: 0.35 }))).toMatchObject({ pass: true, margin: 0 });
    expect(judgeOne(winRate(band), resultWith({ winRate: 0.45 })).pass).toBe(true);
    const low = judgeOne(winRate(band), resultWith({ winRate: 0.3 }));
    expect(low.pass).toBe(false);
    expect(low.margin).toBeCloseTo(-0.05);
    expect(judgeOne(winRate(band), resultWith({ winRate: 0.46 })).pass).toBe(false);
  });

  it('reports a missed goal without failing', () => {
    const target = winRate({ min: 0.27 }, { goal: { min: 0.35 } });
    const verdict = judgeOne(target, resultWith({ winRate: 0.32 }));
    expect(verdict).toMatchObject({ pass: true, goalMet: false });
    const text = formatVerdicts([verdict]);
    expect(text).toContain('35.0% or more: not met');
    expect(text).toContain('Balance check passed');
  });

  it('fails a percentile that lands among unfinished matches', () => {
    const target: Target = { cell: 'c', metric: 'median rounds', band: { max: 25 } };
    const verdict = judgeOne(target, resultWith({ medianRounds: null }));
    expect(verdict).toMatchObject({ pass: false, margin: null });
    expect(formatVerdicts([verdict])).toMatch(/FAIL .*unfinished/);
  });

  it('holds an exploit bot to the reference cell plus the slack', () => {
    const results = (exploit: number) =>
      new Map([
        ['ref', resultWith({ winRate: 0.32 })],
        ['c', resultWith({ winRate: exploit })],
      ]);
    const target = winRate({}, { noBetterThan: { cell: 'ref', slack: 0.07 } });
    expect(judge([target], results(0.39))[0]!.pass).toBe(true);
    expect(judge([target], results(0.4))[0]!.pass).toBe(false);
  });

  it('refuses a target for a cell that was not played', () => {
    expect(() => judge([winRate({})], new Map())).toThrow(/unknown cell 'c'/);
  });

  it('says which targets failed, by how much, in a table that lines up', () => {
    const text = formatVerdicts([
      judgeOne(winRate({ min: 0.6 }), resultWith({ winRate: 0.5 })),
      judgeOne(winRate({ min: 0.4 }), resultWith({ winRate: 0.5 })),
    ]);
    expect(text).toMatch(/\| FAIL +\| c +\| win rate \| 50\.0% +\| 60\.0% or more \| -10\.0 pts/);
    expect(text).toMatch(/\| pass +\| c +\| win rate \| 50\.0% +\| 40\.0% or more \| \+10\.0 pts/);
    expect(text).toContain('1 of 2 targets are out of band');
    const table = text.split('\n').filter((l) => l.startsWith('|'));
    expect(new Set(table.map((l) => l.length)).size).toBe(1);
  });
});

describe('npm run balance:check (issue #122)', () => {
  it('gets the same cell from slices as from one run', () => {
    const play = (firstSeed: number, seeds: number) => playSlice({ cell: CELL, firstSeed, seeds }, {});
    expect(summarizeCell(CELL, [play(1, 1), play(2, 2)])).toEqual(summarizeCell(CELL, [play(1, 3)]));
  });

  it('slices a cell without skipping or repeating a seed', () => {
    const seeds = sliceCell(CELL, 21, 45).flatMap((s) =>
      Array.from({ length: s.seeds }, (_, i) => s.firstSeed + i),
    );
    expect(seeds).toEqual(Array.from({ length: 45 }, (_, i) => 21 + i));
  });

  it('writes a report with the worst seeds only when asked', () => {
    const results = new Map([['c', PLAYED]]);
    expect(formatReport(results, false)).not.toContain('Worst seeds');
    expect(formatReport(results, true)).toContain('#### Worst seeds: standard vs always-scoot+wind');
  });

  it('reads its arguments', () => {
    expect(parseCheckArgs([])).toMatchObject({ seeds: 'gate', audit: false, report: null, overrides: {} });
    expect(
      parseCheckArgs(['--seeds', 'nightly', '--audit', '--report', 'r.md', '--jobs', '2']),
    ).toMatchObject({ seeds: 'nightly', audit: true, report: 'r.md', jobs: 2 });
    expect(() => parseCheckArgs(['--audit'])).toThrow(/--report/);
    expect(() => parseCheckArgs(['--seeds', 'lucky'])).toThrow(/lucky/);
    expect(() => parseCheckArgs(['--matches', '5'])).toThrow(/Unknown argument/);
  });
});
