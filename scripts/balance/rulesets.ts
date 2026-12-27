/**
 * Ruleset overrides for the balance harness (issue #57).
 *
 * The simulation reads its tunable constants straight from the frozen-by-convention
 * objects exported by `src/contracts/sim.ts`. Rather than threading a ruleset parameter
 * through `src/sim/`, the harness patches those shared objects in place for the duration
 * of a run and restores them afterwards. This only ever happens inside the balance
 * process, so shipped defaults and game behaviour are untouched.
 *
 * Unit, radar and wind overrides are numeric. Fair AI preset overrides (`aiDifficulty`) also take
 * the on/off knobs and a `null` empty-probe memory, so AI candidates can be measured the same way.
 *
 * Only call-time-read constants are overridable. A few values are cached at module load
 * inside `src/sim/` (playable bounds, traversable slope, crater roughness, and the wreck
 * contact-clearing radius derived from the widest splash radius), so those are not
 * offered here.
 */

import {
  AI_DIFFICULTY_PRESETS,
  BATTERY_COMMAND_CONFIG,
  CHAFF_CONFIG,
  COUNTER_BATTERY_CONFIG,
  DEFAULT_BATTERY_ROSTER,
  UNIT_PROFILES,
  WIND_CONFIG,
  type AiDifficultyConfig,
  type BatteryRoster,
  type DifficultyPreset,
  type UnitClass,
} from '../../src/contracts/sim';

type NumericLeaves<T> = {
  -readonly [K in keyof T]?: T[K] extends number ? number : T[K] extends boolean ? boolean : T[K] extends object ? NumericLeaves<T[K]> : never;
};

/** Every Fair AI knob of a difficulty preset (numbers, switches and the nullable probe memory). */
type AiDifficultyOverride = {
  -readonly [K in Exclude<keyof AiDifficultyConfig, 'preset' | 'label'>]?: AiDifficultyConfig[K];
};

type UnitProfileOverride = Pick<
  NumericLeaves<(typeof UNIT_PROFILES)[UnitClass]>,
  | 'maxHp'
  | 'firePipCost'
  | 'salvoCount'
  | 'movementBudgetMeters'
  | 'scootClearanceDistanceMeters'
  | 'windSensitivity'
  | 'directHitDamage'
  | 'directHitRadiusMeters'
  | 'splashRadiusMeters'
  | 'splashMaxDamage'
  | 'splashMinDamage'
  | 'dispersion'
>;

export interface RulesetOverrides {
  readonly unitProfiles?: Partial<Record<UnitClass, UnitProfileOverride>>;
  readonly counterBattery?: Pick<
    NumericLeaves<typeof COUNTER_BATTERY_CONFIG>,
    | 'originZoneBaseRadiusMeters'
    | 'lockLevelRadiusMultiplier'
    | 'sameTurnLockEscalation'
    | 'originZoneMinRadiusMeters'
    | 'impactContactExpiryTurns'
    | 'acousticFallbackMultiplier'
    | 'maxOriginZoneWideningMultiplier'
    | 'overclockMultiplier'
    | 'overclockHighGroundMultiplier'
    | 'overclockHighGroundMeters'
    | 'ridgeMaskingMaxMultiplier'
    | 'ridgeMaskingMinHorizonDeg'
    | 'ridgeMaskingFullHorizonDeg'
    | 'ridgeMaskingFanHalfAngleDeg'
    | 'ridgeMaskingFanRays'
    | 'ridgeMaskingMuzzleHeightMeters'
  >;
  readonly wind?: NumericLeaves<typeof WIND_CONFIG>;
  /** Command Pips per turn (issue #111). The Fair AI plans for whatever number it is given. */
  readonly batteryCommand?: NumericLeaves<typeof BATTERY_COMMAND_CONFIG>;
  /** Chaff rounds and clouds (issue #107). */
  readonly chaff?: NumericLeaves<typeof CHAFF_CONFIG>;
  readonly aiDifficulty?: Partial<Record<DifficultyPreset, AiDifficultyOverride>>;
  /** Both sides' default Battery. */
  readonly roster?: BatteryRoster;
}

export interface NamedRuleset {
  readonly name: string;
  readonly description: string;
  readonly overrides: RulesetOverrides;
}

/**
 * Unit profile constants as they stood before the 2026-12 tuning (issue #57). The owner picked
 * `candidate-a` on 2026-12-19 and it became the shipped default, so rulesets that the balance
 * report measured against the old constants spell these out explicitly to stay reproducible.
 */
const PRE_TUNING_2026_12_UNIT_PROFILES = {
  howitzer: {
    movementBudgetMeters: 30,
    scootClearanceDistanceMeters: 15,
    splashRadiusMeters: 14,
    splashMaxDamage: 40,
    splashMinDamage: 5,
  },
  mlrs: {
    movementBudgetMeters: 48,
    scootClearanceDistanceMeters: 24,
    splashRadiusMeters: 10,
    splashMaxDamage: 20,
    splashMinDamage: 4,
  },
} as const satisfies RulesetOverrides['unitProfiles'];

/** Chaff as issue #107 shipped it. */
const BEFORE_STRONGER_CHAFF = {
  chaff: { spendsFireAction: true, originZoneMultiplier: 1.5 },
  aiDifficulty: { standard: { chaffWorth: 0.7 }, veteran: { chaffWorth: 0.7 } },
} as const satisfies RulesetOverrides;

/**
 * Named constant sets from the balance report (`docs/balance/baseline-2026-12.md`), so its
 * before/after numbers are reproducible with `npm run balance -- --ruleset <name>`. Every set
 * except `baseline` uses absolute values, so it means the same thing whatever the defaults are.
 *
 * Caveat: the wreck contact-clearing radius is cached from the widest Splash radius at module
 * load (see above), so `pre-tuning-2026-12` and the rulesets built on it run with the current
 * 18 m value there rather than the old 14 m.
 */
export const NAMED_RULESETS: readonly NamedRuleset[] = [
  {
    name: 'baseline',
    description:
      'Current defaults from src/contracts/sim.ts (no overrides): the candidate-a constants (2026-12-19), Battery Command Pips and the Fair AI presets re-derived for Radar Masking (issues #111, #112 and #106), with Chaff (issue #107), three Command Pips, a Salvo that costs two and a two-shell Howitzer (issue #135), Chaff that leaves the Howitzer its shot (issue #136), and Counter-Battery Lock stepping at most once per Unit per turn.',
    overrides: {},
  },
  {
    name: 'pre-tuning-2026-12',
    description:
      'Defaults before the 2026-12 tuning (the report\'s baseline): Movement Budgets 30/48 m (clearance 15/24 m), Howitzer Splash 14 m 40/5 dmg, MLRS Splash 10 m 20/4 dmg.',
    overrides: {
      unitProfiles: PRE_TUNING_2026_12_UNIT_PROFILES,
    },
  },
  {
    name: 'tight-radar',
    description:
      'Radar only on the pre-tuning-2026-12 constants (negative result): Origin Zone base radii 36/15 -> 22/10 m, lock multipliers 1/0.65/0.4 -> 1/0.55/0.3, min radius 6 -> 4 m.',
    overrides: {
      unitProfiles: PRE_TUNING_2026_12_UNIT_PROFILES,
      counterBattery: {
        originZoneBaseRadiusMeters: { howitzer: 22, mlrs: 10 },
        lockLevelRadiusMultiplier: { 1: 1, 2: 0.55, 3: 0.3 },
        originZoneMinRadiusMeters: 4,
      },
    },
  },
  {
    name: 'movement-only',
    description:
      'Shorter scoots only, on the pre-tuning-2026-12 constants: Movement Budgets Howitzer 30 -> 20 m, MLRS 48 -> 32 m; clearance rings stay at 50% (10/16 m); pre-tuning Splash.',
    overrides: {
      unitProfiles: {
        howitzer: {
          ...PRE_TUNING_2026_12_UNIT_PROFILES.howitzer,
          movementBudgetMeters: 20,
          scootClearanceDistanceMeters: 10,
        },
        mlrs: {
          ...PRE_TUNING_2026_12_UNIT_PROFILES.mlrs,
          movementBudgetMeters: 32,
          scootClearanceDistanceMeters: 16,
        },
      },
    },
  },
  {
    name: 'candidate-a',
    description:
      'Target ~20 rounds (applied as the default on 2026-12-19, so now the same as baseline): Movement Budgets 30/48 -> 18/28 m (clearance 9/14 m) and wider, harder Splash (Howitzer 14 -> 18 m, 40/5 -> 50/8 dmg; MLRS 10 -> 13 m, 20/4 -> 24/6 dmg).',
    overrides: {
      unitProfiles: {
        howitzer: {
          movementBudgetMeters: 18,
          scootClearanceDistanceMeters: 9,
          splashRadiusMeters: 18,
          splashMaxDamage: 50,
          splashMinDamage: 8,
        },
        mlrs: {
          movementBudgetMeters: 28,
          scootClearanceDistanceMeters: 14,
          splashRadiusMeters: 13,
          splashMaxDamage: 24,
          splashMinDamage: 6,
        },
      },
    },
  },
  {
    name: 'candidate-b',
    description:
      'Target ~30 rounds: Movement Budgets 30/48 -> 20/32 m (clearance 10/16 m), candidate-a Splash, and max HP 100/70 -> 80/56.',
    overrides: {
      unitProfiles: {
        howitzer: {
          maxHp: 80,
          movementBudgetMeters: 20,
          scootClearanceDistanceMeters: 10,
          splashRadiusMeters: 18,
          splashMaxDamage: 50,
          splashMinDamage: 8,
        },
        mlrs: {
          maxHp: 56,
          movementBudgetMeters: 32,
          scootClearanceDistanceMeters: 16,
          splashRadiusMeters: 13,
          splashMaxDamage: 24,
          splashMinDamage: 6,
        },
      },
    },
  },
  {
    name: 'pre-difficulty-2026-12',
    description:
      'Fair AI aiming and prediction knobs before the 2026-12 difficulty tuning (issue #75): Recruit 60% wind compensation, 14 m aim spread; Veteran without scoot prediction or a preferred target. The post-fire Scoot chances of that tuning went with Single-Unit Activation (issue #111), so the numbers of its report cannot be reproduced any more.',
    overrides: {
      aiDifficulty: {
        recruit: {
          windCompensationFactor: 0.6,
          aimGroundSpreadMeters: 14,
        },
        veteran: {
          scootPrediction: false,
          scootPredictionFarBias: 0,
          mlrsFocus: false,
        },
      },
    },
  },
  {
    name: 'difficulty-a',
    description:
      'Aiming and prediction knobs of the difficulty separation for scooting play (issue #75), the defaults until Command Pips (issue #111) retuned Recruit: Recruit 40% wind compensation, 26 m aim spread; Veteran scoot prediction (far bias 0.5). Its Howitzer focus is gone: an MLRS that reloads on the move fires every turn too.',
    overrides: {
      aiDifficulty: {
        recruit: {
          windCompensationFactor: 0.4,
          aimGroundSpreadMeters: 26,
        },
        veteran: {
          scootPrediction: true,
          scootPredictionFarBias: 0.5,
        },
      },
    },
  },
  {
    name: 'no-ridge-masking',
    description:
      'Current defaults without Radar Masking (issue #106): terrain never widens an Origin Zone, and the Fair AI does not look for cover.',
    overrides: {
      counterBattery: { ridgeMaskingMaxMultiplier: 1 },
      aiDifficulty: { standard: { ridgeCoverWeight: 0 }, veteran: { ridgeCoverWeight: 0 } },
    },
  },
  {
    name: 'chaff-off',
    description:
      'Current defaults without Chaff (issue #107): every Howitzer starts with 0 rounds. Plays exactly like the game before Chaff.',
    overrides: { chaff: { roundsPerHowitzer: 0 } },
  },
  {
    name: 'before-stronger-chaff',
    description:
      'The Chaff of issue #107, before issue #136: a round spends the Howitzer\'s Fire Action, a cloud widens Origin Zones x1.5, and the Fair AI rates a cloud higher.',
    overrides: BEFORE_STRONGER_CHAFF,
  },
  {
    name: 'before-gun-balance',
    description:
      'The rules before issues #135 and #136: the Chaff of before-stronger-chaff, two Command Pips, every Fire Action costs one, one undispersed Howitzer shell, max HP 100/70/45, no extra AI worth on a Salvo, and a Veteran that Overclocks more.',
    overrides: {
      chaff: BEFORE_STRONGER_CHAFF.chaff,
      batteryCommand: { pipsPerTurn: 2 },
      unitProfiles: {
        howitzer: {
          maxHp: 100,
          salvoCount: 1,
          dispersion: { azimuthDeg: 0, elevationDeg: 0, speedPct: 0 },
        },
        mlrs: { maxHp: 70, firePipCost: 1 },
        radar: { maxHp: 45 },
      },
      aiDifficulty: {
        standard: { salvoWorth: 1, chaffWorth: 0.7 },
        veteran: { salvoWorth: 1, overclockWorth: 0.42, chaffWorth: 0.7 },
      },
    },
  },
  {
    name: 'two-pips-two-shells',
    description:
      'The alternative measured in issue #135: today\'s two-shell Howitzer and max HP, but two Command Pips and every Fire Action costs one.',
    overrides: {
      batteryCommand: { pipsPerTurn: 2 },
      unitProfiles: { mlrs: { firePipCost: 1 } },
      aiDifficulty: { standard: { salvoWorth: 1 }, veteran: { salvoWorth: 1 } },
    },
  },
  {
    name: 'both-trucks-dead',
    description:
      'Current defaults with neither side fielding a Radar Truck (issue #112): both are on Acoustic Fallback from the first shot, as in a late game where both trucks are lost. The guns start where they do in a match without a truck.',
    overrides: { roster: ['howitzer', 'mlrs'] },
  },
];

export function findRuleset(name: string): NamedRuleset {
  const found = NAMED_RULESETS.find((r) => r.name === name);
  if (!found) {
    const known = NAMED_RULESETS.map((r) => r.name).join(', ');
    throw new Error(`Unknown ruleset '${name}'. Known rulesets: ${known}.`);
  }
  return found;
}

type MutableRecord = Record<string, unknown>;

/** Constants where `null` is a legal value (here: unlimited empty-probe memory). */
const NULLABLE_NUMERIC_KEYS: ReadonlySet<string> = new Set(['maxRememberedEmptyProbes']);

function patchLeaves(
  target: MutableRecord,
  patch: MutableRecord,
  pathLabel: string,
  undo: (() => void)[],
): void {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const label = `${pathLabel}.${key}`;
    if (!(key in target)) {
      throw new Error(`Ruleset override '${label}' does not exist in the contracts.`);
    }
    const current = target[key];
    const nullable = NULLABLE_NUMERIC_KEYS.has(key);
    const set = (): void => {
      target[key] = value;
      undo.push(() => {
        target[key] = current;
      });
    };
    if (typeof value === 'number') {
      if (typeof current !== 'number' && !(nullable && current === null)) {
        throw new Error(`Ruleset override '${label}' must target a numeric constant.`);
      }
      if (!Number.isFinite(value)) {
        throw new Error(`Ruleset override '${label}' must be a finite number.`);
      }
      set();
    } else if (typeof value === 'boolean') {
      if (typeof current !== 'boolean') {
        throw new Error(`Ruleset override '${label}' must target an on/off constant.`);
      }
      set();
    } else if (value === null && nullable) {
      set();
    } else if (value !== null && typeof value === 'object') {
      if (current === null || typeof current !== 'object') {
        throw new Error(`Ruleset override '${label}' must target an object.`);
      }
      patchLeaves(current as MutableRecord, value as MutableRecord, label, undo);
    } else {
      throw new Error(`Ruleset override '${label}' has unsupported value ${String(value)}.`);
    }
  }
}

/**
 * Patches the shared contract constants in place and returns a function that restores the
 * previous values. Always call the returned restore function (use try/finally).
 */
export function applyRulesetOverrides(overrides: RulesetOverrides): () => void {
  const undo: (() => void)[] = [];
  try {
    const roots: [MutableRecord, unknown, string][] = [
      [UNIT_PROFILES as unknown as MutableRecord, overrides.unitProfiles, 'UNIT_PROFILES'],
      [
        COUNTER_BATTERY_CONFIG as unknown as MutableRecord,
        overrides.counterBattery,
        'COUNTER_BATTERY_CONFIG',
      ],
      [WIND_CONFIG as unknown as MutableRecord, overrides.wind, 'WIND_CONFIG'],
      [
        BATTERY_COMMAND_CONFIG as unknown as MutableRecord,
        overrides.batteryCommand,
        'BATTERY_COMMAND_CONFIG',
      ],
      [CHAFF_CONFIG as unknown as MutableRecord, overrides.chaff, 'CHAFF_CONFIG'],
      [
        AI_DIFFICULTY_PRESETS as unknown as MutableRecord,
        overrides.aiDifficulty,
        'AI_DIFFICULTY_PRESETS',
      ],
    ];
    for (const [target, patch, label] of roots) {
      if (patch !== undefined) {
        patchLeaves(target, patch as MutableRecord, label, undo);
      }
    }
    if (overrides.roster) {
      const roster = DEFAULT_BATTERY_ROSTER as UnitClass[];
      const previous = roster.splice(0, roster.length, ...overrides.roster);
      undo.push(() => roster.splice(0, roster.length, ...previous));
    }
  } catch (err) {
    for (const fn of undo.reverse()) fn();
    throw err;
  }
  return () => {
    for (const fn of undo.reverse()) fn();
  };
}
