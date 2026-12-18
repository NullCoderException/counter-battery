/**
 * Ruleset overrides for the balance harness (issue #57).
 *
 * The simulation reads its tunable constants straight from the frozen-by-convention
 * objects exported by `src/contracts/sim.ts`. Rather than threading a ruleset parameter
 * through `src/sim/`, the harness patches those shared objects in place for the duration
 * of a run and restores them afterwards. This only ever happens inside the balance
 * process, so shipped defaults and game behaviour are untouched.
 *
 * Only call-time-read constants are overridable. A few values are cached at module load
 * inside `src/sim/` (playable bounds, traversable slope, crater roughness, and the wreck
 * contact-clearing radius derived from the Howitzer splash radius), so those are not
 * offered here.
 */

import {
  AI_DIFFICULTY_PRESETS,
  COUNTER_BATTERY_CONFIG,
  UNIT_PROFILES,
  WIND_CONFIG,
  type DifficultyPreset,
  type UnitClass,
} from '../../src/contracts/sim';

type NumericLeaves<T> = {
  -readonly [K in keyof T]?: T[K] extends number ? number : T[K] extends object ? NumericLeaves<T[K]> : never;
};

type UnitProfileOverride = Pick<
  NumericLeaves<(typeof UNIT_PROFILES)[UnitClass]>,
  | 'maxHp'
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
    | 'originZoneMinRadiusMeters'
    | 'impactContactExpiryTurns'
  >;
  readonly wind?: NumericLeaves<typeof WIND_CONFIG>;
  readonly aiDifficulty?: Partial<
    Record<
      DifficultyPreset,
      Pick<
        NumericLeaves<(typeof AI_DIFFICULTY_PRESETS)[DifficultyPreset]>,
        | 'windCompensationFactor'
        | 'aimGroundSpreadMeters'
        | 'mlrsPostFireScootProbability'
        | 'howitzerPostFireScootOnExposedProbability'
      >
    >
  >;
}

export interface NamedRuleset {
  readonly name: string;
  readonly description: string;
  readonly overrides: RulesetOverrides;
}

/**
 * Candidate constant sets proposed in the balance report. These are NOT applied to the
 * shipped defaults; they exist so the report's before/after numbers are reproducible with
 * `npm run balance -- --ruleset <name>`.
 */
export const NAMED_RULESETS: readonly NamedRuleset[] = [
  {
    name: 'baseline',
    description: 'Current defaults from src/contracts/sim.ts (no overrides).',
    overrides: {},
  },
  {
    name: 'tight-radar',
    description:
      'Radar only (negative result): Origin Zone base radii 36/15 -> 22/10 m, lock multipliers 1/0.65/0.4 -> 1/0.55/0.3, min radius 6 -> 4 m.',
    overrides: {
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
      'Shorter scoots only: Movement Budgets Howitzer 30 -> 20 m, MLRS 48 -> 32 m; clearance rings stay at 50% (10/16 m).',
    overrides: {
      unitProfiles: {
        howitzer: { movementBudgetMeters: 20, scootClearanceDistanceMeters: 10 },
        mlrs: { movementBudgetMeters: 32, scootClearanceDistanceMeters: 16 },
      },
    },
  },
  {
    name: 'candidate-a',
    description:
      'Target ~20 rounds: Movement Budgets 30/48 -> 18/28 m (clearance 9/14 m) and wider, harder Splash (Howitzer 14 -> 18 m, 40/5 -> 50/8 dmg; MLRS 10 -> 13 m, 20/4 -> 24/6 dmg).',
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

function patchNumericLeaves(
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
    if (typeof value === 'number') {
      if (typeof current !== 'number') {
        throw new Error(`Ruleset override '${label}' must target a numeric constant.`);
      }
      if (!Number.isFinite(value)) {
        throw new Error(`Ruleset override '${label}' must be a finite number.`);
      }
      target[key] = value;
      undo.push(() => {
        target[key] = current;
      });
    } else if (value !== null && typeof value === 'object') {
      if (current === null || typeof current !== 'object') {
        throw new Error(`Ruleset override '${label}' must target an object.`);
      }
      patchNumericLeaves(current as MutableRecord, value as MutableRecord, label, undo);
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
        AI_DIFFICULTY_PRESETS as unknown as MutableRecord,
        overrides.aiDifficulty,
        'AI_DIFFICULTY_PRESETS',
      ],
    ];
    for (const [target, patch, label] of roots) {
      if (patch !== undefined) {
        patchNumericLeaves(target, patch as MutableRecord, label, undo);
      }
    }
  } catch (err) {
    for (const fn of undo.reverse()) fn();
    throw err;
  }
  return () => {
    for (const fn of undo.reverse()) fn();
  };
}
