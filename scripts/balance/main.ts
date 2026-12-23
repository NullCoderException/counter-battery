/**
 * `npm run balance` entry point (issue #57). Loaded through Vite's module runner by
 * `scripts/balance/run.mjs` so it can import the TypeScript sources directly.
 *
 * Usage: npm run balance -- [--matches N] [--seed S] [--max-rounds R]
 *          [--difficulty recruit,standard,veteran] [--scoot never,always,half]
 *          [--wind on|off|both] [--ruleset baseline,candidate-a,...] [--list-rulesets]
 *          [--overrides '<RulesetOverrides JSON>']
 *
 * Stdout is deterministic for a given argument set; timing goes to stderr.
 */

import type { DifficultyPreset } from '../../src/contracts/sim';
import {
  runMatch,
  summarize,
  UNIT_CLASSES,
  type CellSummary,
  type FireActionsByClass,
} from './harness';
import { makeProfile, SCOOT_POLICIES, type PlayerProfile, type ScootPolicy } from './player-bot';
import {
  applyRulesetOverrides,
  findRuleset,
  NAMED_RULESETS,
  type NamedRuleset,
  type RulesetOverrides,
} from './rulesets';

const DIFFICULTIES: readonly DifficultyPreset[] = ['recruit', 'standard', 'veteran'];

export interface BalanceOptions {
  readonly matches: number;
  readonly seed: number;
  readonly maxRounds: number;
  readonly difficulties: readonly DifficultyPreset[];
  readonly scoot: readonly ScootPolicy[];
  readonly wind: 'on' | 'off' | 'both';
  readonly rulesets: readonly string[];
  /** Ad-hoc overrides from `--overrides <json>`, run as an extra `custom` ruleset. */
  readonly customOverrides: RulesetOverrides | null;
}

export const DEFAULT_OPTIONS: BalanceOptions = {
  matches: 10,
  seed: 1,
  maxRounds: 100,
  difficulties: DIFFICULTIES,
  scoot: SCOOT_POLICIES,
  wind: 'on',
  rulesets: ['baseline'],
  customOverrides: null,
};

function parseList<T extends string>(raw: string, allowed: readonly T[], flag: string): T[] {
  const items = raw.split(',').map((s) => s.trim()).filter(Boolean);
  for (const item of items) {
    if (!allowed.includes(item as T)) {
      throw new Error(`${flag}: unknown value '${item}' (allowed: ${allowed.join(', ')}).`);
    }
  }
  return items as T[];
}

function parsePositiveInt(raw: string | undefined, flag: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} expects a positive integer.`);
  return n;
}

export function parseArgs(argv: readonly string[]): BalanceOptions | 'list' {
  let opts: BalanceOptions = { ...DEFAULT_OPTIONS };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    const value = argv[i + 1];
    switch (flag) {
      case '--list-rulesets':
        return 'list';
      case '--matches':
        opts = { ...opts, matches: parsePositiveInt(value, flag) };
        i += 1;
        break;
      case '--seed':
        opts = { ...opts, seed: parsePositiveInt(value, flag) };
        i += 1;
        break;
      case '--max-rounds':
        opts = { ...opts, maxRounds: parsePositiveInt(value, flag) };
        i += 1;
        break;
      case '--difficulty':
        opts = { ...opts, difficulties: parseList(value ?? '', DIFFICULTIES, flag) };
        i += 1;
        break;
      case '--scoot':
        opts = { ...opts, scoot: parseList(value ?? '', SCOOT_POLICIES, flag) };
        i += 1;
        break;
      case '--wind': {
        const [w] = parseList(value ?? '', ['on', 'off', 'both'] as const, flag);
        if (!w) throw new Error('--wind expects on, off, or both.');
        opts = { ...opts, wind: w };
        i += 1;
        break;
      }
      case '--ruleset':
        opts = {
          ...opts,
          rulesets: parseList(
            value ?? '',
            NAMED_RULESETS.map((r) => r.name),
            flag,
          ),
        };
        i += 1;
        break;
      case '--overrides':
        opts = { ...opts, customOverrides: JSON.parse(value ?? '') as RulesetOverrides };
        i += 1;
        break;
      default:
        throw new Error(`Unknown argument '${flag}'.`);
    }
  }
  return opts;
}

function profilesFor(opts: BalanceOptions): PlayerProfile[] {
  const winds = opts.wind === 'both' ? [false, true] : [opts.wind === 'on'];
  const out: PlayerProfile[] = [];
  for (const scoot of opts.scoot) for (const w of winds) out.push(makeProfile(scoot, w));
  return out;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const fix = (v: number, d = 2) => v.toFixed(d);
const rounds = (v: number | null, cap: number) => (v === null ? `>${cap}` : String(v));
const quiet = (v: number | null) => (v === null ? 'n/a' : String(v));
const byClass = (v: FireActionsByClass) => UNIT_CLASSES.map((c) => fix(v[c], 1)).join(' / ');

export function formatTable(cells: readonly CellSummary[], maxRounds: number): string {
  const classes = UNIT_CLASSES.join(' / ');
  const header =
    '| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held: scoot-only | Held: no-shot | No-shot: no intel / out of reach / guardrail |' +
    ` Median quiet run | p90 quiet run | No-fire turns | Player fires/match: ${classes} | AI fires/match: ${classes} |`;
  const sep = '|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|';
  const rows = cells.map(
    (c) =>
      `| ${c.difficulty} | ${c.profile} | ${pct(c.winRate)} | ${pct(c.drawRate)} | ${pct(c.lossRate)} | ${pct(c.unfinishedRate)} | ${rounds(c.medianRounds, maxRounds)} | ${rounds(c.p90Rounds, maxRounds)} | ${pct(c.playerContactRate)} | ${pct(c.aiContactRate)} | ${fix(c.playerDamagePerTurn)} | ${fix(c.aiDamagePerTurn)} | ${pct(c.aiHeldFireRate)} | ${pct(c.aiHeldScootOnlyRate)} | ${pct(c.aiHeldNoShotRate)} | ${pct(c.aiHeldNoIntelRate)} / ${pct(c.aiHeldOutOfReachRate)} / ${pct(c.aiHeldGuardrailRate)} |` +
      ` ${quiet(c.medianLongestQuietRun)} | ${quiet(c.p90LongestQuietRun)} | ${pct(c.noFireTurnRate)} | ${byClass(c.playerFireActionsPerMatch)} | ${byClass(c.aiFireActionsPerMatch)} |`,
  );
  return [header, sep, ...rows].join('\n');
}

export function runBalance(opts: BalanceOptions, log: (line: string) => void): void {
  const profiles = profilesFor(opts);
  const seeds = Array.from({ length: opts.matches }, (_, i) => opts.seed + i);
  log(
    `Counter-Battery balance run: ${opts.matches} matches per cell, seeds ${seeds[0]}..${seeds[seeds.length - 1]}, cap ${opts.maxRounds} rounds.`,
  );
  log('');
  const rulesets: NamedRuleset[] = opts.rulesets.map(findRuleset);
  if (opts.customOverrides) {
    rulesets.push({
      name: 'custom',
      description: `Ad-hoc overrides: \`${JSON.stringify(opts.customOverrides)}\``,
      overrides: opts.customOverrides,
    });
  }
  for (const ruleset of rulesets) {
    const started = performance.now();
    const restore = applyRulesetOverrides(ruleset.overrides);
    const cells: CellSummary[] = [];
    try {
      for (const difficulty of opts.difficulties) {
        for (const profile of profiles) {
          const records = seeds.map((seed) =>
            runMatch({ seed, difficulty, profile, maxRounds: opts.maxRounds }),
          );
          cells.push(summarize(difficulty, profile.name, records));
        }
      }
    } finally {
      restore();
    }
    log(`### Ruleset: ${ruleset.name}`);
    log('');
    log(ruleset.description);
    log('');
    log(formatTable(cells, opts.maxRounds));
    log('');
    process.stderr.write(
      `[balance] ${ruleset.name}: ${cells.length * seeds.length} matches in ${((performance.now() - started) / 1000).toFixed(1)} s\n`,
    );
  }
}

export function main(argv: readonly string[]): void {
  const parsed = parseArgs(argv);
  if (parsed === 'list') {
    for (const r of NAMED_RULESETS) console.log(`${r.name}: ${r.description}`);
    return;
  }
  runBalance(parsed, (line) => console.log(line));
}
