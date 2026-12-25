import { afterEach, beforeEach } from 'vitest';
import { applyRulesetOverrides, type RulesetOverrides } from '../../scripts/balance/rulesets';

/**
 * A Howitzer that fires one shell with no dispersion, for tests of what a projectile does (flight,
 * Splash, Craters, Impact Contacts) rather than of how many leave the barrel and how they spread.
 */
export const ONE_EXACT_SHELL: RulesetOverrides = {
  unitProfiles: {
    howitzer: { salvoCount: 1, dispersion: { azimuthDeg: 0, elevationDeg: 0, speedPct: 0 } },
  },
};

/** Runs every test of the calling file or `describe` under `overrides`. */
export function useRules(overrides: RulesetOverrides): void {
  let restore: () => void;
  beforeEach(() => {
    restore = applyRulesetOverrides(overrides);
  });
  afterEach(() => restore());
}

/** Runs one synchronous block under `overrides`. */
export function withRules<T>(overrides: RulesetOverrides, run: () => T): T {
  const restore = applyRulesetOverrides(overrides);
  try {
    return run();
  } finally {
    restore();
  }
}
