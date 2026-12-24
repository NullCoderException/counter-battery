/**
 * `npm run balance:check` (issue #122): plays the cells that `targets.ts` needs, prints one
 * pass/fail table and fails when any target is out of band.
 *
 * Usage: npm run balance:check -- [--seeds gate|nightly] [--audit] [--report <file>] [--jobs N]
 *          [--ruleset <name>] [--overrides '<RulesetOverrides JSON>']
 *
 * `--seeds nightly` plays the larger seed set and the rest of the grid. `--report` writes the full
 * harness tables to a file, with the worst seeds of each cell under `--audit`. The overrides try
 * out constants without editing the contracts, as in `npm run balance`.
 *
 * Stdout and the report are deterministic for the same arguments, however many jobs share the
 * work. Timing goes to stderr. Exit code: 0 in band, 1 out of band, 2 the check itself failed.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { formatAudit } from './audit';
import { summarizeCell, type CellResult, type Slice, type SliceRecords } from './cells';
import type { SliceRequest } from './check-worker';
import type { DuelSummary } from './duel';
import type { CellSummary } from './harness';
import {
  botAuditEntry,
  duelAuditEntry,
  formatDuelTable,
  formatRadarTable,
  formatShapeTable,
  formatTable,
  parseList,
  parsePositiveInt,
} from './main';
import { findRuleset, NAMED_RULESETS, type RulesetOverrides } from './rulesets';
import {
  MAX_ROUNDS,
  NIGHTLY_EXTRA_CELLS,
  SEED_SETS,
  TARGET_CELLS,
  TARGETS,
  type Cell,
  type Metric,
  type Range,
  type Target,
} from './targets';

// ---------------------------------------------------------------------------
// Judging
// ---------------------------------------------------------------------------

const RATES: readonly Metric[] = [
  'win rate',
  'North win rate',
  'opening side win rate',
  'no-fire turns',
];
const isRate = (metric: Metric) => RATES.includes(metric);

/** `null` when the percentile falls among unfinished matches. */
export function readMetric(result: CellResult, metric: Metric): number | null {
  const { shape } = result.summary;
  switch (metric) {
    case 'win rate':
      return result.kind === 'bot' ? result.summary.winRate : result.summary.aWinRate;
    case 'North win rate':
      return result.kind === 'bot' ? result.summary.winRate : result.summary.northWinRate;
    case 'opening side win rate':
      return result.kind === 'bot' ? result.summary.winRate : result.summary.openerWinRate;
    case 'median rounds':
      return result.summary.medianRounds;
    case 'median quiet run':
      return result.kind === 'bot'
        ? result.summary.medianLongestQuietRun
        : result.summary.medianQuietRun;
    case 'p90 quiet run':
      return result.kind === 'bot' ? result.summary.p90LongestQuietRun : result.summary.p90QuietRun;
    case 'no-fire turns':
      return result.summary.noFireTurnRate;
    case 'median first blood':
      return shape.medianFirstBlood;
    case 'p90 first blood':
      return shape.p90FirstBlood;
    case 'median endgame drag':
      return shape.medianEndgameDrag;
    case 'p90 endgame drag':
      return shape.p90EndgameDrag;
  }
}

export interface Verdict {
  readonly target: Target;
  readonly matches: number;
  readonly value: number | null;
  readonly band: Range;
  /** Distance to the nearest edge of the band, negative outside it; `null` without a value. */
  readonly margin: number | null;
  readonly pass: boolean;
  /** `null` when the target has no separate goal. */
  readonly goalMet: boolean | null;
}

/** Counts divide into fractions such as 0.35000000000000003; that is not over 0.35. */
const EPSILON = 1e-9;

function marginIn(value: number, { min = -Infinity, max = Infinity }: Range): number {
  return Math.min(value - min, max - value);
}

export function judge(
  targets: readonly Target[],
  results: ReadonlyMap<string, CellResult>,
): Verdict[] {
  const read = (cell: string, metric: Metric) => {
    const result = results.get(cell);
    if (!result) throw new Error(`Target '${metric}' names the unknown cell '${cell}'.`);
    return { value: readMetric(result, metric), matches: result.records.length };
  };
  return targets.map((target) => {
    const { value, matches } = read(target.cell, target.metric);
    let band = target.band;
    if (target.noBetterThan) {
      const reference = read(target.noBetterThan.cell, target.metric).value;
      if (reference === null) throw new Error(`'${target.noBetterThan.cell}' has no reference value.`);
      band = { ...band, max: reference + target.noBetterThan.slack };
    }
    const margin = value === null ? null : marginIn(value, band);
    return {
      target,
      matches,
      value,
      band,
      margin,
      pass: margin !== null && margin >= -EPSILON,
      goalMet: target.goal
        ? value !== null && marginIn(value, target.goal) >= -EPSILON
        : null,
    };
  });
}

// ---------------------------------------------------------------------------
// Printing
// ---------------------------------------------------------------------------

const show = (metric: Metric, v: number) =>
  isRate(metric) ? `${(v * 100).toFixed(1)}%` : String(v);

function showRange(metric: Metric, { min, max }: Range): string {
  if (min !== undefined && max !== undefined) return `${show(metric, min)} to ${show(metric, max)}`;
  if (min !== undefined) return `${show(metric, min)} or more`;
  if (max !== undefined) return `${show(metric, max)} or less`;
  return 'any';
}

/** A Markdown table padded so that it also lines up in a terminal. */
function alignedTable(rows: readonly (readonly string[])[]): string {
  const widths = rows[0]!.map((_, col) => Math.max(...rows.map((row) => row[col]!.length)));
  const line = (cells: readonly string[]) =>
    `| ${cells.map((c, i) => c.padEnd(widths[i]!)).join(' | ')} |`;
  return [line(rows[0]!), line(widths.map((w) => '-'.repeat(w))), ...rows.slice(1).map(line)].join('\n');
}

/** The pass/fail table, then the verdict in words. */
export function formatVerdicts(verdicts: readonly Verdict[]): string {
  const rows = verdicts.map(({ target, matches, value, band, margin, pass, goalMet }) => {
    const { cell, metric, goal } = target;
    return [
      pass ? 'pass' : 'FAIL',
      cell,
      metric,
      value === null ? 'unfinished' : show(metric, value),
      showRange(metric, band),
      margin === null ? '-' : `${margin >= 0 ? '+' : ''}${show(metric, margin).replace('%', ' pts')}`,
      goal ? `${showRange(metric, goal)}: ${goalMet ? 'met' : 'not met'}` : 'same as band',
      String(matches),
    ];
  });
  const failed = verdicts.filter((v) => !v.pass).length;
  const unmet = verdicts.filter((v) => v.goalMet === false).length;
  return [
    alignedTable([
      ['Result', 'Cell', 'Metric', 'Measured', 'Band', 'Margin', 'Goal', 'Matches'],
      ...rows,
    ]),
    '',
    failed === 0
      ? `**Balance check passed**: all ${verdicts.length} targets are in band.`
      : `**Balance check failed**: ${failed} of ${verdicts.length} targets are out of band. If the change means to move them, update scripts/balance/targets.ts in the same PR.`,
    `Goals not met yet: ${unmet}. Goals never fail the check.`,
  ].join('\n');
}

export function formatReport(results: ReadonlyMap<string, CellResult>, audit: boolean): string {
  const bots: CellSummary[] = [];
  const duels: DuelSummary[] = [];
  const audits: string[] = [];
  for (const result of results.values()) {
    if (result.kind === 'bot') bots.push(result.summary);
    else duels.push(result.summary);
    if (audit) {
      const entries =
        result.kind === 'bot'
          ? result.records.map(botAuditEntry)
          : result.records.map(duelAuditEntry);
      audits.push(formatAudit(result.summary.shape.label, entries));
    }
  }
  const sections = [
    '### Scripted bots against the Fair AI',
    formatTable(bots, MAX_ROUNDS),
    formatShapeTable(bots.map((c) => c.shape), MAX_ROUNDS),
    formatRadarTable(bots.map((c) => c.shape)),
    '### AI against AI, sides swapped',
    formatDuelTable(duels, MAX_ROUNDS),
    formatShapeTable(duels.map((c) => c.shape), MAX_ROUNDS),
    formatRadarTable(duels.map((c) => c.shape)),
  ];
  if (audit) {
    sections.push(
      '### Worst seeds',
      'Open one in the browser with `?seed=<seed>`: same Battlefield, spawns and Turn 1 wind.',
      ...audits,
    );
  }
  return sections.join('\n\n');
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

/** Small enough to share the work evenly, large enough to keep messages between threads rare. */
const SLICE_SEEDS = 20;

export function sliceCell(cell: Cell, firstSeed: number, seeds: number): Slice[] {
  const slices: Slice[] = [];
  for (let at = 0; at < seeds; at += SLICE_SEEDS) {
    slices.push({ cell, firstSeed: firstSeed + at, seeds: Math.min(SLICE_SEEDS, seeds - at) });
  }
  return slices;
}

/** Plays the slices on `jobs` threads and returns their records in the order given. */
async function playSlices(
  slices: readonly Slice[],
  overrides: RulesetOverrides,
  jobs: number,
  workerFile: string,
): Promise<SliceRecords[]> {
  const played: SliceRecords[] = [];
  let next = 0;
  const workers = Array.from({ length: Math.min(jobs, slices.length) }, () => new Worker(workerFile));
  try {
    await Promise.all(
      workers.map(
        (worker) =>
          new Promise<void>((resolve, reject) => {
            let current = 0;
            const sendNext = () => {
              current = next;
              next += 1;
              const slice = slices[current];
              if (slice) worker.postMessage({ slice, overrides } satisfies SliceRequest);
              else resolve();
            };
            worker.on('message', (records: SliceRecords) => {
              played[current] = records;
              sendNext();
            });
            worker.on('error', reject);
            worker.on('exit', (code) => reject(new Error(`A balance thread stopped (code ${code}).`)));
            sendNext();
          }),
      ),
    );
  } finally {
    await Promise.all(workers.map((w) => w.terminate()));
  }
  return played;
}

export interface CheckOptions {
  readonly seeds: keyof typeof SEED_SETS;
  readonly audit: boolean;
  readonly report: string | null;
  readonly jobs: number;
  readonly overrides: RulesetOverrides;
}

export function parseCheckArgs(argv: readonly string[]): CheckOptions {
  let opts: CheckOptions = {
    seeds: 'gate',
    audit: false,
    report: null,
    jobs: availableParallelism(),
    overrides: {},
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    if (flag === '--audit') {
      opts = { ...opts, audit: true };
      continue;
    }
    i += 1;
    const value = argv[i] ?? '';
    switch (flag) {
      case '--seeds': {
        const [seeds] = parseList(value, Object.keys(SEED_SETS) as (keyof typeof SEED_SETS)[], flag);
        if (!seeds) throw new Error('--seeds expects gate or nightly.');
        opts = { ...opts, seeds };
        break;
      }
      case '--report':
        if (!value) throw new Error('--report expects a file.');
        opts = { ...opts, report: value };
        break;
      case '--jobs':
        opts = { ...opts, jobs: parsePositiveInt(value, flag) };
        break;
      case '--ruleset': {
        const [name] = parseList(value, NAMED_RULESETS.map((r) => r.name), flag);
        if (!name) throw new Error('--ruleset expects a name.');
        opts = { ...opts, overrides: findRuleset(name).overrides };
        break;
      }
      case '--overrides':
        opts = { ...opts, overrides: JSON.parse(value) as RulesetOverrides };
        break;
      default:
        throw new Error(`Unknown argument '${flag}'.`);
    }
  }
  if (opts.audit && !opts.report) throw new Error('--audit needs --report <file> to write to.');
  return opts;
}

/** Returns whether every target is in band. */
export async function main(argv: readonly string[], workerFile: string): Promise<boolean> {
  const opts = parseCheckArgs(argv);
  const { firstSeed, scale } = SEED_SETS[opts.seeds];
  const cells = Object.entries(
    opts.seeds === 'nightly' ? { ...TARGET_CELLS, ...NIGHTLY_EXTRA_CELLS } : TARGET_CELLS,
  );
  const started = performance.now();
  const plan = cells.map(([name, cell]) => ({
    name,
    cell,
    slices: sliceCell(cell, firstSeed, cell.seeds * scale),
  }));
  const played = await playSlices(
    plan.flatMap((p) => p.slices),
    opts.overrides,
    opts.jobs,
    workerFile,
  );
  const results = new Map<string, CellResult>();
  let at = 0;
  for (const { name, cell, slices } of plan) {
    results.set(name, summarizeCell(cell, played.slice(at, at + slices.length)));
    at += slices.length;
  }

  const lastSeed = firstSeed + Math.max(...cells.map(([, c]) => c.seeds)) * scale - 1;
  const intro = `## Balance check: ${opts.seeds} seeds ${firstSeed}..${lastSeed}`;
  const verdicts = judge(TARGETS, results);
  const table = `${intro}\n\n${formatVerdicts(verdicts)}`;
  console.log(table);
  if (opts.report) {
    mkdirSync(path.dirname(path.resolve(opts.report)), { recursive: true });
    writeFileSync(opts.report, `${table}\n\n${formatReport(results, opts.audit)}\n`);
  }
  const matches = [...results.values()].reduce((sum, r) => sum + r.records.length, 0);
  process.stderr.write(
    `[balance:check] ${matches} matches on ${opts.jobs} threads in ${((performance.now() - started) / 1000).toFixed(1)} s\n`,
  );
  return verdicts.every((v) => v.pass);
}
