/**
 * `npm run balance` entry point (issue #57). Loaded through Vite's module runner by
 * `scripts/balance/run.mjs` so it can import the TypeScript sources directly.
 *
 * Usage: npm run balance -- [--mode bot-vs-ai|ai-vs-ai] [--matches N] [--seed S] [--max-rounds R]
 *          [--audit] [--ruleset baseline,candidate-a,...] [--overrides '<RulesetOverrides JSON>']
 *   bot-vs-ai (default): [--difficulty recruit,standard,veteran] [--wind on|off|both] [--by-archetype]
 *          [--bot always-scoot,...] or its older form [--scoot never,always,half]
 *   ai-vs-ai: [--matchup standard:standard,veteran:standard,...] [--swap-sides]
 *   npm run balance -- --list-rulesets | --list-bots
 *
 * `--by-archetype` follows every cell with the same matches split by Battlefield archetype.
 * `--matches` counts seeds. With `--swap-sides` each seed is played 2 or 4 times (see `duel.ts`).
 *
 * Stdout is deterministic for a given argument set; timing goes to stderr.
 */

import type { DifficultyPreset } from '../../src/contracts/sim';
import { formatAudit, type AuditEntry } from './audit';
import { BOTS, findBot, makeBotProfile, REFERENCE_BOTS, type PlayerProfile } from './bots';
import {
  duelLegs,
  isMirror,
  matchupName,
  runDuel,
  summarizeDuels,
  type DuelRecord,
  type DuelSummary,
  type Matchup,
} from './duel';
import {
  runMatch,
  summarize,
  type CellSummary,
  type FireActionsByClass,
  type MatchRecord,
  type ShapeSummary,
} from './harness';
import { ACTION_MIX, ARMED_CLASSES, type MatchLog } from './match-log';
import { SCOOT_POLICIES } from './player-bot';
import {
  applyRulesetOverrides,
  findRuleset,
  NAMED_RULESETS,
  type NamedRuleset,
  type RulesetOverrides,
} from './rulesets';

const DIFFICULTIES: readonly DifficultyPreset[] = ['recruit', 'standard', 'veteran'];

const MODES = ['bot-vs-ai', 'ai-vs-ai'] as const;

/** Flags that only mean something in one mode; using one in the other is an error. */
const MODE_FLAGS: Readonly<Record<(typeof MODES)[number], readonly string[]>> = {
  'bot-vs-ai': ['--difficulty', '--scoot', '--bot', '--wind', '--by-archetype'],
  'ai-vs-ai': ['--matchup', '--swap-sides'],
};

/** The three mirrors, then each preset against every one below it. */
export const DEFAULT_MATCHUPS: readonly Matchup[] = [
  { a: 'recruit', b: 'recruit' },
  { a: 'standard', b: 'standard' },
  { a: 'veteran', b: 'veteran' },
  { a: 'standard', b: 'recruit' },
  { a: 'veteran', b: 'standard' },
  { a: 'veteran', b: 'recruit' },
];

export interface BalanceOptions {
  readonly mode: (typeof MODES)[number];
  readonly matches: number;
  readonly seed: number;
  readonly maxRounds: number;
  readonly difficulties: readonly DifficultyPreset[];
  /** Registered bot names (`bot-vs-ai`). */
  readonly bots: readonly string[];
  readonly wind: 'on' | 'off' | 'both';
  readonly matchups: readonly Matchup[];
  readonly swapSides: boolean;
  /** Also summarize the matches of each Battlefield archetype on their own (`bot-vs-ai`). */
  readonly byArchetype: boolean;
  /** Also print the worst seeds of every cell. */
  readonly audit: boolean;
  readonly rulesets: readonly string[];
  /** Ad-hoc overrides from `--overrides <json>`, run as an extra `custom` ruleset. */
  readonly customOverrides: RulesetOverrides | null;
}

export const DEFAULT_OPTIONS: BalanceOptions = {
  mode: 'bot-vs-ai',
  matches: 10,
  seed: 1,
  maxRounds: 100,
  difficulties: DIFFICULTIES,
  bots: REFERENCE_BOTS.map((b) => b.name),
  wind: 'on',
  matchups: DEFAULT_MATCHUPS,
  swapSides: false,
  byArchetype: false,
  audit: false,
  rulesets: ['baseline'],
  customOverrides: null,
};

export function parseList<T extends string>(raw: string, allowed: readonly T[], flag: string): T[] {
  const items = raw.split(',').map((s) => s.trim()).filter(Boolean);
  for (const item of items) {
    if (!allowed.includes(item as T)) {
      throw new Error(`${flag}: unknown value '${item}' (allowed: ${allowed.join(', ')}).`);
    }
  }
  return items as T[];
}

export function parsePositiveInt(raw: string | undefined, flag: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} expects a positive integer.`);
  return n;
}

function parseMatchup(raw: string): Matchup {
  const [a, b, ...rest] = parseList(raw.replaceAll(':', ','), DIFFICULTIES, '--matchup');
  if (!a || !b || rest.length > 0) {
    throw new Error(`--matchup expects pairs such as veteran:standard, got '${raw}'.`);
  }
  return { a, b };
}

export function parseArgs(
  argv: readonly string[],
): BalanceOptions | 'list-rulesets' | 'list-bots' {
  let opts: BalanceOptions = { ...DEFAULT_OPTIONS };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]!;
    const value = argv[i + 1];
    switch (flag) {
      case '--list-rulesets':
        return 'list-rulesets';
      case '--list-bots':
        return 'list-bots';
      case '--mode': {
        const [mode] = parseList(value ?? '', MODES, flag);
        if (!mode) throw new Error(`--mode expects ${MODES.join(' or ')}.`);
        opts = { ...opts, mode };
        i += 1;
        break;
      }
      case '--matchup':
        opts = { ...opts, matchups: (value ?? '').split(',').map(parseMatchup) };
        i += 1;
        break;
      case '--swap-sides':
        opts = { ...opts, swapSides: true };
        break;
      case '--by-archetype':
        opts = { ...opts, byArchetype: true };
        break;
      case '--audit':
        opts = { ...opts, audit: true };
        break;
      case '--bot':
        opts = { ...opts, bots: parseList(value ?? '', BOTS.map((b) => b.name), flag) };
        i += 1;
        break;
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
        opts = {
          ...opts,
          bots: parseList(value ?? '', SCOOT_POLICIES, flag).map((p) => `${p}-scoot`),
        };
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
  for (const mode of MODES) {
    const stray = mode === opts.mode ? undefined : MODE_FLAGS[mode].find((f) => argv.includes(f));
    if (stray) throw new Error(`${stray} only applies to --mode ${mode}.`);
  }
  return opts;
}

function profilesFor(opts: BalanceOptions): PlayerProfile[] {
  const winds = opts.wind === 'both' ? [false, true] : [opts.wind === 'on'];
  const out: PlayerProfile[] = [];
  for (const name of opts.bots) for (const w of winds) out.push(makeBotProfile(findBot(name), w));
  return out;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
/** Win rates in duels are read against bands a few points wide, so they keep a decimal. */
const pct1 = (v: number) => `${(v * 100).toFixed(1)}%`;
const fix = (v: number, d = 2) => v.toFixed(d);
const rounds = (v: number | null, cap: number) => (v === null ? `>${cap}` : String(v));
const quiet = (v: number | null) => (v === null ? 'n/a' : String(v));
const byClass = (v: FireActionsByClass) => ARMED_CLASSES.map((c) => fix(v[c], 1)).join(' / ');

export function formatTable(cells: readonly CellSummary[], maxRounds: number): string {
  const classes = ARMED_CLASSES.join(' / ');
  const header =
    '| Difficulty | Profile | Win | Draw | Loss | Unfin. | Median rds | p90 rds | Player contact/shot | AI contact/shot | Player dmg/turn | AI dmg/turn | AI held fire | Held by choice: chaff / reload / overclock / scoot | Held: no-shot | No-shot: no intel / out of reach / guardrail |' +
    ` Median quiet run | p90 quiet run | No-fire turns | Player fires/match: ${classes} | AI fires/match: ${classes} |`;
  const sep = '|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|';
  const rows = cells.map(
    (c) =>
      `| ${c.difficulty} | ${c.profile} | ${pct(c.winRate)} | ${pct(c.drawRate)} | ${pct(c.lossRate)} | ${pct(c.unfinishedRate)} | ${rounds(c.medianRounds, maxRounds)} | ${rounds(c.p90Rounds, maxRounds)} | ${pct(c.playerContactRate)} | ${pct(c.aiContactRate)} | ${fix(c.playerDamagePerTurn)} | ${fix(c.aiDamagePerTurn)} | ${pct(c.aiHeldFireRate)} | ${pct(c.aiHeldChoseChaffRate)} / ${pct(c.aiHeldChoseReloadRate)} / ${pct(c.aiHeldChoseOverclockRate)} / ${pct(c.aiHeldChoseScootRate)} | ${pct(c.aiHeldNoShotRate)} | ${pct(c.aiHeldNoIntelRate)} / ${pct(c.aiHeldOutOfReachRate)} / ${pct(c.aiHeldGuardrailRate)} |` +
      ` ${quiet(c.medianLongestQuietRun)} | ${quiet(c.p90LongestQuietRun)} | ${pct(c.noFireTurnRate)} | ${byClass(c.playerFireActionsPerMatch)} | ${byClass(c.aiFireActionsPerMatch)} |`,
  );
  return [header, sep, ...rows].join('\n');
}

export function formatDuelTable(cells: readonly DuelSummary[], maxRounds: number): string {
  const header =
    '| A vs B | Matches | A win | B win | Draw | Unfin. | North win | South win | Opening side win | Median rds | p90 rds | A contact/shot | B contact/shot | A dmg/turn | B dmg/turn | Median quiet run | p90 quiet run | No-fire turns |';
  const sep = '|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|';
  const rows = cells.map((c) => {
    // In a mirror A and B are the same AI, and without a swap the opener is always North.
    const vs = (v: number) => (isMirror(c.matchup) ? 'n/a' : pct1(v));
    const opener = c.swapSides ? pct1(c.openerWinRate) : 'n/a';
    return (
      `| ${matchupName(c.matchup)} | ${c.matches} | ${vs(c.aWinRate)} | ${vs(c.bWinRate)} | ${pct1(c.drawRate)} | ${pct1(c.unfinishedRate)} |` +
      ` ${pct1(c.northWinRate)} | ${pct1(c.southWinRate)} | ${opener} | ${rounds(c.medianRounds, maxRounds)} | ${rounds(c.p90Rounds, maxRounds)} |` +
      ` ${pct(c.aContactRate)} | ${pct(c.bContactRate)} | ${fix(c.aDamagePerTurn)} | ${fix(c.bDamagePerTurn)} |` +
      ` ${quiet(c.medianQuietRun)} | ${quiet(c.p90QuietRun)} | ${pct(c.noFireTurnRate)} |`
    );
  });
  return [header, sep, ...rows].join('\n');
}

export function formatShapeTable(cells: readonly ShapeSummary[], maxRounds: number): string {
  const mix = ACTION_MIX.map((m) => m.label).join(' / ');
  const header = `| Match shape | First blood, median rd | First blood, p90 rd | Endgame drag, median rds | Endgame drag, p90 rds | Share of turns: ${mix} |`;
  const sep = '|---|--:|--:|--:|--:|---|';
  const drag = (v: number | null) => (v === null ? 'unfin.' : String(v));
  const rows = cells.map((c) => {
    const shares = c.actionMix.map((m) => `${m.who}: ${m.shares.map(pct).join(' / ')}`);
    return `| ${c.label} | ${rounds(c.medianFirstBlood, maxRounds)} | ${rounds(c.p90FirstBlood, maxRounds)} | ${drag(c.medianEndgameDrag)} | ${drag(c.p90EndgameDrag)} | ${shares.join('; ')} |`;
  });
  return [header, sep, ...rows].join('\n');
}

/** Three Pips can be spent in some eighty ways, most of them rare. */
const LISTED_PIP_SPENDS = 8;

/** How each side spent its Command Pips per turn, and how varied that was (issue #111). */
export function formatPipTable(cells: readonly ShapeSummary[]): string {
  const header = `| Pip spends per turn | Who | Action entropy, bits | Most common turns |`;
  const sep = '|---|---|--:|---|';
  const rows = cells.flatMap((c) =>
    c.pipSpends.map((m) => {
      const common = [...m.shares]
        .slice(0, LISTED_PIP_SPENDS)
        .map(([spend, share]) => `${spend} ${pct(share)}`);
      return `| ${c.label} | ${m.who} | ${fix(m.entropyBits)} | ${common.join(', ')} |`;
    }),
  );
  return [header, sep, ...rows].join('\n');
}

/** How often each side Overclocks, loses its Radar Truck, and holds fire under an Overclock (issue #112). */
export function formatRadarTable(cells: readonly ShapeSummary[]): string {
  const header =
    '| Radar Truck | Who | Turns with an Overclock | Truck lost, share of matches | Median round lost | Turns right after an enemy Overclock | of those, held fire | Held fire on other turns |';
  const sep = '|---|---|--:|--:|--:|--:|--:|--:|';
  const rows = cells.flatMap((c) =>
    c.radar.map(
      (r) =>
        `| ${c.label} | ${r.who} | ${pct1(r.overclockRate)} | ${pct(r.lostRate)} | ${r.medianLostRound ?? 'n/a'} | ${r.turnsAfterOverclock} | ${r.turnsAfterOverclock > 0 ? pct1(r.heldAfterOverclockRate) : 'n/a'} | ${pct1(r.heldOtherwiseRate)} |`,
    ),
  );
  return [header, sep, ...rows].join('\n');
}

/** A few refusals are normal for the reference bots; a pile of them means a bot is broken. */
function noteRejections(cell: string, logs: readonly MatchLog[]): void {
  const count = logs.reduce((sum, log) => sum + log.rejectedCommands, 0);
  if (count > 0) process.stderr.write(`[balance] ${cell}: ${count} commands rejected\n`);
}

interface CellReport {
  readonly tables: readonly string[];
  readonly audits: readonly string[];
  readonly matches: number;
}

function playBotCells(opts: BalanceOptions, seeds: readonly number[]): CellReport {
  const cells: CellSummary[] = [];
  const audits: string[] = [];
  for (const difficulty of opts.difficulties) {
    for (const profile of profilesFor(opts)) {
      const records = seeds.map((seed) =>
        runMatch({ seed, difficulty, profile, maxRounds: opts.maxRounds }),
      );
      const cell = summarize(difficulty, profile.name, records);
      cells.push(cell);
      if (opts.byArchetype) {
        for (const archetype of [...new Set(records.map((m) => m.log.archetype))].sort()) {
          const subset = records.filter((m) => m.log.archetype === archetype);
          const label = `${profile.name}, ${archetype} (${subset.length})`;
          cells.push(summarize(difficulty, label, subset));
        }
      }
      noteRejections(cell.shape.label, records.map((m) => m.log));
      if (opts.audit) {
        audits.push(formatAudit(cell.shape.label, records.map(botAuditEntry)));
      }
    }
  }
  return {
    tables: [
      formatTable(cells, opts.maxRounds),
      formatShapeTable(cells.map((c) => c.shape), opts.maxRounds),
      formatPipTable(cells.map((c) => c.shape)),
      formatRadarTable(cells.map((c) => c.shape)),
    ],
    audits,
    matches: cells.length * seeds.length,
  };
}

export const botAuditEntry = ({ result, log, shape }: MatchRecord): AuditEntry => ({
  arrangement: '',
  result: `player ${result}`,
  log,
  shape,
});

export function duelAuditEntry({ matchup, leg, log, shape }: DuelRecord): AuditEntry {
  const seats = isMirror(matchup)
    ? ''
    : `${matchup.a} ${leg.aSide}, ${matchup.b} ${leg.aSide === 'north' ? 'south' : 'north'}, `;
  const winner = log.winner === leg.aSide ? matchup.a : matchup.b;
  return {
    arrangement: `${seats}${leg.startingSide} opens`,
    result:
      log.winner === 'unfinished'
        ? 'unfinished'
        : log.winner === null
          ? 'draw'
          : `${winner} (${log.winner}) won`,
    log,
    shape,
  };
}

function playDuelCells(opts: BalanceOptions, seeds: readonly number[]): CellReport {
  const cells: DuelSummary[] = [];
  const audits: string[] = [];
  for (const matchup of opts.matchups) {
    const legs = duelLegs(matchup, opts.swapSides);
    const records = seeds.flatMap((seed) =>
      legs.map((leg) => runDuel(matchup, leg, seed, opts.maxRounds)),
    );
    cells.push(summarizeDuels(matchup, opts.swapSides, records));
    noteRejections(matchupName(matchup), records.map((r) => r.log));
    if (opts.audit) {
      audits.push(formatAudit(matchupName(matchup), records.map(duelAuditEntry)));
    }
  }
  return {
    tables: [
      formatDuelTable(cells, opts.maxRounds),
      formatShapeTable(cells.map((c) => c.shape), opts.maxRounds),
      formatPipTable(cells.map((c) => c.shape)),
      formatRadarTable(cells.map((c) => c.shape)),
    ],
    audits,
    matches: cells.reduce((sum, c) => sum + c.matches, 0),
  };
}

export function runBalance(opts: BalanceOptions, log: (line: string) => void): void {
  const seeds = Array.from({ length: opts.matches }, (_, i) => opts.seed + i);
  const isDuel = opts.mode === 'ai-vs-ai';
  const size = `${opts.matches} ${isDuel ? 'seeds' : 'matches'} per cell`;
  const swap = isDuel && opts.swapSides ? ', sides swapped' : '';
  log(
    `Counter-Battery ${isDuel ? 'AI-vs-AI' : 'balance'} run: ${size}${swap}, seeds ${seeds[0]}..${seeds[seeds.length - 1]}, cap ${opts.maxRounds} rounds.`,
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
    let report: CellReport;
    try {
      report = isDuel ? playDuelCells(opts, seeds) : playBotCells(opts, seeds);
    } finally {
      restore();
    }
    log(`### Ruleset: ${ruleset.name}`);
    log('');
    log(ruleset.description);
    log('');
    const intro = opts.audit
      ? ['Open a worst seed in the browser with `?seed=<seed>`: same Battlefield, spawns and Turn 1 wind.']
      : [];
    for (const section of [...report.tables, ...intro, ...report.audits]) {
      log(section);
      log('');
    }
    process.stderr.write(
      `[balance] ${ruleset.name}: ${report.matches} matches in ${((performance.now() - started) / 1000).toFixed(1)} s\n`,
    );
  }
}

export function main(argv: readonly string[]): void {
  const parsed = parseArgs(argv);
  if (typeof parsed === 'string') {
    const listed = parsed === 'list-bots' ? BOTS : NAMED_RULESETS;
    for (const { name, description } of listed) console.log(`${name}: ${description}`);
    return;
  }
  runBalance(parsed, (line) => console.log(line));
}
