import { afterEach, describe, expect, it } from 'vitest';
import {
  AI_DIFFICULTY_PRESETS,
  CHAFF_CONFIG,
  COUNTER_BATTERY_CONFIG,
  type AiDifficultyConfig,
  type DifficultyPreset,
  type JsonObject,
  type MatchEngine,
  type MatchSnapshot,
  type Vec2,
} from '../../src/contracts/sim';
import { createAiCommander, createMatch, restoreMatch } from '../../src/sim';

const RADIUS = CHAFF_CONFIG.cloudRadiusMeters;
const PRESETS = AI_DIFFICULTY_PRESETS as Record<DifficultyPreset, AiDifficultyConfig>;
const ORIGINALS = { ...PRESETS };
const SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);

const GUNS = { howitzer: { x: 20, z: 80 }, mlrs: { x: -8, z: 88 } } as const;

/** A wide, aged fix on the enemy MLRS: enough to shoot at, not enough to be sure of. */
const zone = (patch: JsonObject = {}): JsonObject => ({
  id: 'oz-mlrs',
  sourceUnitId: 'north-mlrs',
  unitClass: 'mlrs',
  center: { x: 26, z: -68 },
  radiusMeters: 26,
  lockLevel: 1,
  createdOnTurn: 3,
  ageTurns: 1,
  ...patch,
});
const cloud = (side: 'north' | 'south', center: Vec2, lastTurn = 6): JsonObject => ({
  id: `chaff-${side}`,
  side,
  center: { ...center, y: 10 },
  radiusMeters: RADIUS,
  createdOnTurn: 3,
  lastTurn,
});

interface Setup {
  /** The south MLRS fired last turn and has not Scooted since. */
  readonly exposed?: boolean;
  readonly originZones?: readonly JsonObject[];
  readonly impactContacts?: readonly JsonObject[];
  readonly clouds?: readonly JsonObject[];
  readonly chaffRounds?: number;
  readonly north?: Readonly<Record<string, Vec2>>;
}

/** South to move on turn 4 of a windless flat match. */
function southToMove(setup: Setup = {}): MatchEngine {
  const snap = JSON.parse(
    JSON.stringify(createMatch({ seed: 107, flatTerrain: true }).exportSnapshot()),
  ) as MatchSnapshot;
  const units = (snap.state.units as unknown as (JsonObject & { id: string })[]).map((u) => {
    if (u.id === 'south-howitzer') {
      const remainingChaffRounds = setup.chaffRounds ?? CHAFF_CONFIG.roundsPerHowitzer;
      return { ...u, ...GUNS.howitzer, remainingChaffRounds };
    }
    if (u.id === 'south-mlrs') {
      const lastFiredPosition = setup.exposed ? { ...GUNS.mlrs } : null;
      return { ...u, ...GUNS.mlrs, lastFiredPosition, needsReload: setup.exposed === true };
    }
    return { ...u, ...(setup.north?.[u.id] as JsonObject | undefined) };
  });
  return restoreMatch({
    ...snap,
    state: {
      ...snap.state,
      turnNumber: 4,
      activeSide: 'south',
      wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
      deploymentZones: { north: null, south: null },
      units,
      originZones: { north: [], south: [...(setup.originZones ?? [zone()])] },
      impactContacts: { north: [], south: [...(setup.impactContacts ?? [])] },
      chaffClouds: [...(setup.clouds ?? [])],
    },
  });
}

function play(engine: MatchEngine, difficulty: DifficultyPreset, seed: number) {
  const ai = createAiCommander({ side: 'south', difficulty, seed });
  return ai.playTurn(engine);
}
const chaffTurns = (difficulty: DifficultyPreset, setup: Setup) =>
  SEEDS.filter((seed) => play(southToMove(setup), difficulty, seed).firedChaff).length;

describe('Fair AI Commander with Chaff (issue #107)', () => {
  afterEach(() => {
    Object.assign(PRESETS, ORIGINALS);
  });

  it.each([
    ['standard', { exposed: true }],
    // Veteran rather takes any fair shot, or Overclocks when it knows nothing, so its fix is stale here.
    ['veteran', { exposed: true, originZones: [zone({ createdOnTurn: 1, ageTurns: 4 })] }],
  ] as const)('%s hangs a cloud over an exposed MLRS when it has no sure target', (difficulty, setup) => {
    {
      let screened = 0;
      for (const seed of SEEDS) {
        const engine = southToMove(setup);
        if (!play(engine, difficulty, seed).firedChaff) continue;
        const view = engine.getFactionView('south');
        expect(view.chaffClouds).toHaveLength(1);
        const { center } = view.chaffClouds[0]!;
        expect(Math.hypot(center.x - GUNS.mlrs.x, center.z - GUNS.mlrs.z)).toBeLessThan(RADIUS);
        expect(view.friendlyUnits[0]!.remainingChaffRounds).toBe(CHAFF_CONFIG.roundsPerHowitzer - 1);
        screened += 1;
      }
      expect(screened, difficulty).toBeGreaterThan(SEEDS.length / 3);
    }
  });

  it('still fires a gun on some of the turns it fires Chaff (issue #136)', () => {
    const turns = SEEDS.map((seed) => play(southToMove({ exposed: true }), 'standard', seed));
    expect(turns.some((t) => t.firedChaff && t.fired)).toBe(true);
  });

  it('Recruit never fires Chaff', () => {
    expect(PRESETS.recruit.chaffWorth).toBe(0);
    expect(chaffTurns('recruit', { exposed: true })).toBe(0);
  });

  it('keeps its Chaff when nobody is exposed, a sure target is up, a cloud still hangs or none is left', () => {
    const contact: JsonObject = {
      id: 'ic-1',
      position: { x: 26, y: 10, z: -68 },
      hitBand: 'direct',
      createdOnTurn: 4,
      ageTurns: 0,
      affectedUnitIds: ['north-mlrs'],
    };
    const cases: Readonly<Record<string, Setup>> = {
      'nobody exposed': {},
      'fresh Impact Contact': { exposed: true, impactContacts: [contact] },
      'tight Origin Zone': { exposed: true, originZones: [zone({ radiusMeters: 9, createdOnTurn: 4, ageTurns: 0 })] },
      'cloud still up': { exposed: true, clouds: [cloud('south', { x: 6, z: 84 })] },
      'no rounds left': { exposed: true, chaffRounds: 0 },
    };
    for (const [name, setup] of Object.entries(cases)) {
      for (const difficulty of ['standard', 'veteran'] as const) {
        expect(chaffTurns(difficulty, setup), `${difficulty}, ${name}`).toBe(0);
      }
    }
  });

  it('decides on Chaff alike wherever the hidden enemy really stands', () => {
    for (const seed of SEEDS.slice(0, 6)) {
      const played = (mlrs: Vec2) => {
        const engine = southToMove({ exposed: true, north: { 'north-mlrs': mlrs } });
        const summary = play(engine, 'veteran', seed);
        const { friendlyUnits, chaffClouds } = engine.getFactionView('south');
        return { summary, friendlyUnits, chaffClouds };
      };
      expect(played({ x: -100, z: -100 })).toEqual(played({ x: 100, z: -96 }));
    }
  });

  /** Mean distance of the first turn's bursts from the middle of the cloud on one flank of the zone. */
  function meanMissFromCloud(seeds = 40): number {
    const middle = { x: 50, z: -68 };
    let sum = 0;
    let count = 0;
    for (let seed = 1; seed <= seeds; seed += 1) {
      const engine = southToMove({
        chaffRounds: 0,
        north: { 'north-howitzer': { x: -100, z: -100 }, 'north-mlrs': { x: 100, z: -100 } },
        originZones: [
          zone({
            sourceUnitId: 'north-howitzer',
            unitClass: 'howitzer',
            center: { x: 6, z: -68 },
            radiusMeters:
              COUNTER_BATTERY_CONFIG.originZoneBaseRadiusMeters.howitzer *
              CHAFF_CONFIG.originZoneMultiplier,
            createdOnTurn: 4,
            ageTurns: 0,
          }),
        ],
        clouds: [cloud('north', middle)],
      });
      play(engine, 'veteran', seed);
      for (const e of engine.getIncomingTimeline('north')?.events ?? []) {
        if (e.type !== 'projectile_impacted' || e.outOfBounds) continue;
        sum += Math.hypot(e.position.x - middle.x, e.position.z - middle.z);
        count += 1;
      }
    }
    expect(count).toBeGreaterThan(seeds / 2);
    return sum / count;
  }

  it('Veteran reads a wide zone next to a cloud as a shot from under the cloud', () => {
    const reading = meanMissFromCloud();
    PRESETS.veteran = { ...ORIGINALS.veteran, readsRidgeMasking: false };
    expect(reading).toBeLessThan(meanMissFromCloud() - 1);
  });

  it('never shells an enemy cloud that no intel points at', () => {
    for (const difficulty of ['standard', 'veteran'] as const) {
      for (const seed of SEEDS) {
        const engine = southToMove({
          originZones: [],
          clouds: [cloud('north', { x: 20, z: -70 })],
        });
        expect(play(engine, difficulty, seed).fired, `${difficulty} seed ${seed}`).toBe(false);
      }
    }
  });
});
