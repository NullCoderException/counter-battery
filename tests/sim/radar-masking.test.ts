import { afterEach, describe, expect, it } from 'vitest';
import {
  AI_DIFFICULTY_PRESETS,
  BATTLEFIELD_CONFIG,
  COUNTER_BATTERY_CONFIG,
  type AiDifficultyConfig,
  type BattlefieldArchetype,
  type DifficultyPreset,
  type FactionSide,
  type FactionView,
  type MatchEngine,
  type MatchSnapshot,
  type TurnCommand,
  type UnitId,
  type Vec2,
} from '../../src/contracts/sim';
import {
  createAiCommander,
  createMatch,
  readRadarMasking,
  restoreMatch,
} from '../../src/sim';

const ARCHETYPES: readonly BattlefieldArchetype[] = [
  'central_ridge_passes',
  'twin_ridges_valley',
  'rolling_highlands',
];
const CFG = COUNTER_BATTERY_CONFIG;
const BASE = CFG.originZoneBaseRadiusMeters;
const MAX = CFG.ridgeMaskingMaxMultiplier;
const { gridVertices: N, cellSizeMeters: CELL, halfWorldSizeMeters: HALF } = BATTLEFIELD_CONFIG;

type HeightAt = (x: number, z: number) => number;

function heightmap(heightAt: HeightAt): number[] {
  return Array.from({ length: N * N }, (_, i) =>
    heightAt((i % N) * CELL - HALF, Math.floor(i / N) * CELL - HALF),
  );
}

/** A ridge running East to West, 10 m above flat ground, with its crest at `crestZ`. */
const ridgeAt =
  (crestZ: number, x0: number = -HALF, x1: number = HALF): HeightAt =>
  (x, z) =>
    10 + (x >= x0 && x <= x1 ? 10 * Math.max(0, 1 - Math.abs(z - crestZ) / 14) : 0);

interface Setup {
  readonly heightAt?: HeightAt;
  readonly units?: Readonly<Record<UnitId, Partial<Vec2> & { hp?: number }>>;
}

/** A windless flat match with its own terrain and any Units moved. */
function matchWith({ heightAt = () => 10, units = {} }: Setup): MatchEngine {
  const snap = JSON.parse(
    JSON.stringify(createMatch({ seed: 106, flatTerrain: true }).exportSnapshot()),
  ) as MatchSnapshot;
  const heights = heightmap(heightAt);
  const all = snap.state.units as unknown as readonly { readonly id: UnitId }[];
  return restoreMatch({
    ...snap,
    state: {
      ...snap.state,
      heights,
      initialHeights: heights,
      wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
      units: all.map((u) => ({ ...u, ...units[u.id] })),
    },
  });
}

function turn(engine: MatchEngine, side: FactionSide, ...commands: readonly TurnCommand[]): void {
  for (const command of [...commands, { type: 'end_turn' } as const]) {
    const result = engine.dispatch(side, command);
    if (!result.ok) throw new Error(`${command.type} rejected: ${result.code}`);
  }
}

const fire = (unitId: UnitId): TurnCommand => ({
  type: 'fire',
  unitId,
  aim: { azimuthDeg: 90, elevationDeg: 45, powerPct: 40 },
});
const zoneRadius = (engine: MatchEngine, viewer: FactionSide, source: UnitId): number =>
  engine.getFactionView(viewer).intel.originZones.find((z) => z.sourceUnitId === source)!
    .radiusMeters;
const maskingAt = (view: FactionView, unitId: UnitId, at?: Vec2): number =>
  readRadarMasking(view, unitId, at)!.multiplier;

const restores: (() => void)[] = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
});

/** Changes shared constants for one test. */
function patch<T extends object>(target: T, values: Partial<T>): void {
  const before = { ...target };
  Object.assign(target, values);
  restores.push(() => Object.assign(target, before));
}
const patchAi = (difficulty: DifficultyPreset, values: Partial<AiDifficultyConfig>): void =>
  patch(AI_DIFFICULTY_PRESETS[difficulty] as AiDifficultyConfig, values);

describe('Radar Masking (issue #106)', () => {
  describe('forward horizon', () => {
    it('is 1 on open ground and grows smoothly to the cap behind a ridge', () => {
      expect(maskingAt(matchWith({}).getFactionView('north'), 'north-howitzer')).toBe(1);

      const view = matchWith({ heightAt: ridgeAt(-40) }).getFactionView('north');
      const profile = Array.from({ length: 111 }, (_, i) =>
        maskingAt(view, 'north-howitzer', { x: 0, z: -110 + i / 2 }),
      );
      expect(profile[0]).toBeLessThan(1.05);
      expect(Math.max(...profile)).toBeCloseTo(MAX, 5);
      profile.forEach((m, i) => {
        expect(m).toBeGreaterThanOrEqual(1);
        expect(m).toBeLessThanOrEqual(MAX);
        // Half a metre of driving never makes it jump.
        if (i > 0) expect(Math.abs(m - profile[i - 1]!)).toBeLessThan(0.1);
      });
    });

    it('counts only high ground towards the opposing half, for either side alike', () => {
      const view = matchWith({ heightAt: ridgeAt(-40) }).getFactionView('north');
      const behind = { x: 0, z: -56 };
      const beyond = { x: 0, z: -24 };
      expect(maskingAt(view, 'north-howitzer', behind)).toBeGreaterThan(1.3);
      expect(maskingAt(view, 'north-howitzer', beyond)).toBe(1);

      const mirrored = matchWith({ heightAt: ridgeAt(40) }).getFactionView('south');
      for (const z of [-100, -70, -56, -50, -24, 0]) {
        expect(maskingAt(mirrored, 'south-howitzer', { x: 0, z: -z })).toBeCloseTo(
          maskingAt(view, 'north-howitzer', { x: 0, z }),
          6,
        );
      }
    });

    it.each(ARCHETYPES)('is deterministic, never narrows and tells ground apart on %s', (archetype) => {
      const read = () => {
        const engine = createMatch({ seed: 7, archetype });
        return (['north', 'south'] as const).flatMap((side) => {
          const view = engine.getFactionView(side);
          const back = side === 'north' ? -1 : 1;
          return Array.from({ length: 180 }, (_, i) =>
            maskingAt(view, `${side}-howitzer`, {
              x: -112 + (i % 15) * 16,
              z: back * (28 + Math.floor(i / 15) * 7),
            }),
          );
        });
      };
      const values = read();
      expect(read()).toEqual(values);
      expect(Math.min(...values)).toBe(1);
      expect(Math.max(...values)).toBeGreaterThan(CFG.ridgeMaskingMaskedMultiplier);
      expect(Math.max(...values)).toBeLessThanOrEqual(MAX);
    });

    it('follows Craters: digging away the crest takes the cover with it', () => {
      const at = { x: 0, z: -56 };
      const intact = matchWith({ heightAt: ridgeAt(-40) }).getFactionView('north');
      const breached = matchWith({
        heightAt: (x, z) => Math.min(ridgeAt(-40)(x, z), Math.hypot(x, z + 40) < 14 ? 11 : 99),
      }).getFactionView('north');
      expect(maskingAt(breached, 'north-howitzer', at)).toBeLessThan(
        maskingAt(intact, 'north-howitzer', at) - 0.1,
      );
    });

    it('reads every constant at call time', () => {
      const view = matchWith({ heightAt: ridgeAt(-40) }).getFactionView('north');
      patch(CFG as { ridgeMaskingMaxMultiplier: number }, { ridgeMaskingMaxMultiplier: 1 });
      expect(maskingAt(view, 'north-howitzer', { x: 0, z: -56 })).toBe(1);
    });
  });

  describe('Origin Zones', () => {
    const MASKED: Setup = {
      heightAt: ridgeAt(-40),
      units: { 'north-howitzer': { x: 0, z: -54 }, 'north-mlrs': { x: 60, z: -54 } },
    };

    it('widens the zone of every shot, while the Lock still tightens it', () => {
      const engine = matchWith(MASKED);
      const masking = maskingAt(engine.getFactionView('north'), 'north-howitzer');
      expect(masking).toBeGreaterThan(1.4);
      for (const lock of [1, 2, 3] as const) {
        turn(engine, 'north', fire('north-howitzer'));
        expect(zoneRadius(engine, 'south', 'north-howitzer')).toBeCloseTo(
          BASE.howitzer * CFG.lockLevelRadiusMultiplier[lock] * masking,
          3,
        );
        turn(engine, 'south');
      }
    });

    it('shares its cap with Acoustic Fallback', () => {
      const engine = matchWith({ ...MASKED, units: { ...MASKED.units, 'south-radar': { hp: 0 } } });
      turn(engine, 'north', fire('north-howitzer'));
      expect(zoneRadius(engine, 'south', 'north-howitzer')).toBeCloseTo(
        BASE.howitzer * CFG.maxOriginZoneWideningMultiplier,
        5,
      );
    });

    it('hides an Overclocking Radar Truck too, but does nothing against an Overclock', () => {
      const setup: Setup = {
        heightAt: ridgeAt(-40),
        units: { ...MASKED.units, 'north-radar': { x: -60, z: -54 } },
      };
      const quiet = matchWith(setup);
      turn(quiet, 'north', { type: 'overclock_radar', unitId: 'north-radar' });
      expect(zoneRadius(quiet, 'south', 'north-radar')).toBeGreaterThan(BASE.radar * 1.4);

      const engine = matchWith(setup);
      turn(engine, 'north');
      turn(engine, 'south', { type: 'overclock_radar', unitId: 'south-radar' });
      expect(readRadarMasking(engine.getFactionView('north'), 'north-howitzer')).toMatchObject({
        cover: 'masked',
        defeatedByOverclock: true,
      });
      turn(engine, 'north', fire('north-howitzer'), {
        type: 'overclock_radar',
        unitId: 'north-radar',
      });
      expect(zoneRadius(engine, 'south', 'north-howitzer')).toBeCloseTo(
        BASE.howitzer * CFG.overclockMultiplier,
        5,
      );
      expect(zoneRadius(engine, 'south', 'north-radar')).toBe(BASE.radar);
      turn(engine, 'south');
      // The EM Origin Zone has aged, so cover works again.
      expect(
        readRadarMasking(engine.getFactionView('north'), 'north-howitzer')!.defeatedByOverclock,
      ).toBe(false);
    });

    it('gives the observer the width and no other word about cover', () => {
      const engine = matchWith(MASKED);
      turn(engine, 'north', fire('north-howitzer'));
      const zone = engine.getFactionView('south').intel.originZones[0]!;
      expect(Object.keys(zone).sort()).toEqual(
        ['ageTurns', 'center', 'createdOnTurn', 'freshness', 'id', 'lockLevel', 'radiusMeters', 'sourceUnitId', 'unitClass'],
      );
      expect(JSON.stringify(engine.getFactionView('south'))).not.toMatch(/mask|ridge/i);
      expect(readRadarMasking(engine.getFactionView('south'), 'north-howitzer')).toBeNull();
    });
  });

  describe('Fair AI Commander', () => {
    /**
     * South fires its guns from open ground with a ridge in Scoot reach to one flank only. Returns the
     * mean masking of where the guns stand after `seeds` separate first turns.
     */
    function meanCoverTaken(difficulty: DifficultyPreset, seeds = 24): number {
      let sum = 0;
      let count = 0;
      for (let seed = 1; seed <= seeds; seed += 1) {
        const engine = matchWith({
          heightAt: ridgeAt(48),
          units: { 'south-howitzer': { x: 26, z: 84 }, 'south-mlrs': { x: -26, z: 84 } },
        });
        turn(engine, 'north', fire('north-howitzer'));
        createAiCommander({ side: 'south', difficulty, seed }).playTurn(engine);
        const view = engine.getFactionView('south');
        for (const unit of view.friendlyUnits) {
          if (unit.lastFiredPosition === null || !unit.lockResetCleared) continue;
          sum += maskingAt(view, unit.id);
          count += 1;
        }
      }
      expect(count).toBeGreaterThan(5);
      return sum / count;
    }

    it('Standard and Veteran Scoot towards cover', () => {
      for (const difficulty of ['standard', 'veteran'] as const) {
        const withCover = meanCoverTaken(difficulty);
        patchAi(difficulty, { ridgeCoverWeight: 0 });
        expect(withCover, difficulty).toBeGreaterThan(meanCoverTaken(difficulty) + 0.03);
      }
    });

    it('Recruit ignores cover', () => {
      expect(AI_DIFFICULTY_PRESETS.recruit).toMatchObject({
        ridgeCoverWeight: 0,
        readsRidgeMasking: false,
      });
      expect(AI_DIFFICULTY_PRESETS.standard.readsRidgeMasking).toBe(false);
    });

    /** The north Howitzer has fired twice from behind a ridge that covers one side of its zone only. */
    const HALF_COVERED: Setup = {
      heightAt: ridgeAt(-40, -HALF, 0),
      units: { 'north-howitzer': { x: -16, z: -54 }, 'north-mlrs': { x: 80, z: -100 } },
    };

    /** Mean miss distance of Veteran's first shot, over `seeds`, from where the Howitzer stands. */
    function meanMiss(seeds = 40): number {
      let sum = 0;
      let count = 0;
      for (let seed = 1; seed <= seeds; seed += 1) {
        const engine = matchWith(HALF_COVERED);
        turn(engine, 'north', fire('north-howitzer'));
        turn(engine, 'south');
        turn(engine, 'north', fire('north-howitzer'));
        const ai = createAiCommander({ side: 'south', difficulty: 'veteran', seed });
        ai.playTurn(engine);
        const impacts = engine
          .getIncomingTimeline('north')!
          .events.filter((e) => e.type === 'projectile_impacted');
        const target = engine.getFactionView('north').friendlyUnits[0]!.position;
        for (const impact of impacts) {
          sum += Math.hypot(impact.position.x - target.x, impact.position.z - target.z);
          count += 1;
        }
      }
      expect(count).toBeGreaterThan(seeds / 2);
      return sum / count;
    }

    it('Veteran reads a wide zone as a shot from behind the ridge', () => {
      const reading = meanMiss();
      patchAi('veteran', { readsRidgeMasking: false });
      expect(reading).toBeLessThan(meanMiss() - 1);
    });

    it('decides alike wherever the hidden Unit behind a wide zone really stands', () => {
      const engine = matchWith(HALF_COVERED);
      turn(engine, 'north', fire('north-howitzer'));
      const snap = JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot;
      const played = (position: Vec2) => {
        const moved = snap.state.units as unknown as readonly { readonly id: UnitId }[];
        const fork = restoreMatch({
          ...snap,
          state: {
            ...snap.state,
            units: moved.map((u) => (u.id === 'north-howitzer' ? { ...u, ...position } : u)),
          },
        });
        const ai = createAiCommander({ side: 'south', difficulty: 'veteran', seed: 3 });
        const summary = ai.playTurn(fork);
        return { summary, ai: ai.exportSnapshot().prngState, own: fork.getFactionView('south').friendlyUnits };
      };
      // One spot is fully masked, the other open ground; both are far from where the shot lands.
      expect(played({ x: -110, z: -54 })).toEqual(played({ x: 110, z: -20 }));
    });
  });
});
