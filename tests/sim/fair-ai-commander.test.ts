import { describe, expect, it } from 'vitest';
import {
  AI_DIFFICULTY_PRESETS,
  BATTLEFIELD_CONFIG,
  TIMELINE_CONFIG,
  UNIT_PROFILES,
  type AiCommanderSnapshot,
  type DifficultyPreset,
  type JsonObject,
  type MaskedProjectileLaunchedEvent,
  type MatchSnapshot,
  type ProjectileImpactedEvent,
  type TurnBeatEvent,
  type TurnHeldFireEvent,
} from '../../src/contracts/sim';
import {
  createAiCommander,
  createMatch,
  diagnoseAiHoldFire,
  restoreAiCommander,
  restoreMatch,
  solveAimForTarget,
} from '../../src/sim';
import { withRules } from '../support/rules';

const ALL_PRESETS: readonly DifficultyPreset[] = ['recruit', 'standard', 'veteran'];

function createCustomFlatSnapshot(overrides: JsonObject): MatchSnapshot {
  const base = createMatch({ seed: 4040, flatTerrain: true });
  const snap = JSON.parse(JSON.stringify(base.exportSnapshot())) as MatchSnapshot;
  return {
    ...snap,
    state: {
      ...snap.state,
      ...overrides,
    },
  };
}

describe('Fair AI Commander (Recruit / Standard / Veteran), Non-Interference & Soak (public src/sim seam, #40, ADR-0005)', () => {
  it('NON-INTERFERENCE FOG-OF-WAR TEST: identical FactionView(south), AiCommanderSnapshot, and match PRNG with relocated hidden North Units produce bit-for-bit identical AI decisions across Recruit, Standard, and Veteran', () => {
    for (const preset of ALL_PRESETS) {
      const base = createMatch({
        seed: 4001,
        archetype: 'central_ridge_passes',
      });

      // Play 1 North turn (fire Howitzer so South has a Fresh Origin Zone + cleared Deployment Zone)
      const nView = base.getFactionView('north');
      const dz = nView.intel.deploymentZone!;
      const solved = solveAimForTarget(
        nView,
        'north-howitzer',
        { x: dz.center.x, y: 12, z: dz.center.z },
        45,
      );
      base.dispatch('north', {
        type: 'fire',
        unitId: 'north-howitzer',
        aim: { azimuthDeg: solved.azimuthDeg, elevationDeg: 45, powerPct: solved.powerPct },
      });
      base.dispatch('north', { type: 'end_turn' });

      // Populate deterministic AI epistemic memory on AiCommanderSnapshot prior to fork
      const baseAiSnap = createAiCommander({
        side: 'south',
        difficulty: preset,
        seed: 4001,
      }).exportSnapshot();
      const seededAiSnap: AiCommanderSnapshot = {
        ...baseAiSnap,
        memory: {
          probedEmptySpots: [
            { x: -18, z: -66 },
            { x: 14, z: -74, turnNumber: 1, clearRadiusMeters: 18 },
          ],
          lastScootDirByUnit: {
            'south-howitzer': { x: 1, z: 0 },
          },
        },
      };

      const snapA = JSON.parse(JSON.stringify(base.exportSnapshot())) as MatchSnapshot;
      const stateA = snapA.state as Record<string, unknown>;

      // Fork snapB with bit-identical FactionView('south') and prngState,
      // but relocate BOTH hidden living North Units to completely different coordinates!
      const snapB = JSON.parse(JSON.stringify(snapA)) as MatchSnapshot;
      const unitsB = (snapB.state as Record<string, unknown>).units as Array<{
        id: string;
        side: string;
        x: number;
        z: number;
      }>;
      for (const u of unitsB) {
        if (u.side === 'north') {
          u.x = u.id === 'north-howitzer' ? -105 : 105;
          u.z = -105;
        }
      }
      const unitsA = stateA.units as Array<{ id: string; side: string; x: number; z: number }>;
      for (const u of unitsA) {
        if (u.side === 'north') {
          u.x = u.id === 'north-howitzer' ? -100 : 92;
          u.z = u.id === 'north-howitzer' ? -50 : -102;
        }
      }

      const engineA = restoreMatch(snapA);
      const engineB = restoreMatch(snapB);
      const aiA = restoreAiCommander(JSON.parse(JSON.stringify(seededAiSnap)) as AiCommanderSnapshot);
      const aiB = restoreAiCommander(JSON.parse(JSON.stringify(seededAiSnap)) as AiCommanderSnapshot);

      expect(engineA.getFactionView('south')).toEqual(engineB.getFactionView('south'));
      expect(engineA.exportSnapshot().prngState).toEqual(engineB.exportSnapshot().prngState);

      const sumA = aiA.playTurn(engineA);
      const sumB = aiB.playTurn(engineB);
      expect(sumA).toEqual(sumB);

      // Bit-for-bit identical incoming recap timeline for North
      expect(engineA.getIncomingTimeline('north')).toEqual(engineB.getIncomingTimeline('north'));

      // Bit-for-bit identical South unit states
      expect(engineA.getFactionView('south').friendlyUnits).toEqual(
        engineB.getFactionView('south').friendlyUnits,
      );

      // Bit-for-bit identical post-turn match PRNG and AI commander snapshot (PRNG + memory)
      expect(engineA.exportSnapshot().prngState).toEqual(engineB.exportSnapshot().prngState);
      expect(aiA.exportSnapshot()).toEqual(aiB.exportSnapshot());
    }
  });

  it('records each clean miss with its round and cleared radius in AiCommanderSnapshot, and keeps both through a snapshot (#75)', () => {
    const engine = createMatch({ seed: 4040 });
    const ai = createAiCommander({ side: 'south', difficulty: 'veteran', seed: 4040 });
    const nView = engine.getFactionView('north');
    const dz = nView.intel.deploymentZone!;
    const solved = solveAimForTarget(
      nView,
      'north-howitzer',
      { x: dz.center.x, y: 12, z: dz.center.z },
      45,
    );
    engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: solved.azimuthDeg, elevationDeg: 45, powerPct: solved.powerPct },
    });
    engine.dispatch('north', { type: 'end_turn' });

    // Park the North Units in a far corner so the AI's shot is a clean miss whatever it aims at.
    const snap = JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot;
    const units = (snap.state as Record<string, unknown>).units as Array<{
      id: string;
      side: string;
      x: number;
      z: number;
    }>;
    for (const u of units) {
      if (u.side === 'north') {
        u.x = u.id === 'north-howitzer' ? 108 : 100;
        u.z = 108;
      }
    }
    const restored = restoreMatch(snap);
    const summary = ai.playTurn(restored);
    expect(summary.fired).toBe(true);
    expect(
      restored.getIncomingTimeline('north')!.events.some((e) => e.type === 'turn_held_fire'),
    ).toBe(false);

    const aiAfter = ai.exportSnapshot();
    const memory = aiAfter.memory as {
      probedEmptySpots: Array<{ x: number; z: number; turnNumber?: number; clearRadiusMeters?: number }>;
    };
    expect(memory.probedEmptySpots).toHaveLength(1);
    const probe = memory.probedEmptySpots[0]!;
    expect(probe.turnNumber).toBe(1);
    expect([
      UNIT_PROFILES.howitzer.splashRadiusMeters,
      UNIT_PROFILES.mlrs.splashRadiusMeters,
    ]).toContain(probe.clearRadiusMeters);

    // Round trip keeps the new fields; a probe without optional fields still restores.
    const roundTrip = restoreAiCommander(
      JSON.parse(JSON.stringify(aiAfter)) as AiCommanderSnapshot,
    ).exportSnapshot();
    expect(roundTrip.memory).toEqual(memory);

    const legacy: AiCommanderSnapshot = {
      ...JSON.parse(JSON.stringify(aiAfter)),
      memory: {
        probedEmptySpots: [{ x: probe.x, z: probe.z }],
        lastScootDirByUnit: {},
      },
    };
    const legacyMemory = restoreAiCommander(legacy).exportSnapshot().memory as typeof memory;
    expect(legacyMemory.probedEmptySpots).toEqual([{ x: probe.x, z: probe.z }]);
  });

  it('diagnoses a held-fire turn with a ready Unit and no Battlefield Intel as no_intel (#74)', () => {
    const snap = createCustomFlatSnapshot({
      turnNumber: 2,
      activeSide: 'south',
      deploymentZones: { north: null, south: null },
      originZones: { north: [], south: [] },
      impactContacts: { north: [], south: [] },
    });
    const engine = restoreMatch(snap);
    const ai = createAiCommander({ side: 'south', difficulty: 'standard', seed: 4040 });
    const southView = engine.getFactionView('south');
    expect(southView.friendlyUnits.some((u) => !u.destroyed && u.needsReload === false)).toBe(true);
    expect(diagnoseAiHoldFire(southView, 'standard', { reloaded: false, overclocked: false, firedChaff: false })).toBe('no_intel');
    const summary = ai.playTurn(engine);
    expect(summary.fired).toBe(false);
    expect(
      engine.getIncomingTimeline('north')!.events.some((e) => e.type === 'turn_held_fire'),
    ).toBe(true);
  });

  it('implements Command Pip deduction, role-matched Howitzer/MLRS selection, the empty-rack turn of a solo MLRS, and snapshot memory parity', () => {
    // 1. Command Pip deduction on Veteran: Fresh Origin Zones of both guns are all three Pips spent on
    //    firing, so nobody moved and last turn's Impact Contact still marks its Unit
    const deductionSnap = createCustomFlatSnapshot({
      turnNumber: 2,
      activeSide: 'south',
      wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
      deploymentZones: { north: null, south: null },
      originZones: {
        north: [],
        south: [
          {
            id: 'oz-north-mlrs-fresh',
            sourceUnitId: 'north-mlrs',
            unitClass: 'mlrs',
            center: { x: 45, z: -60 },
            radiusMeters: 15,
            lockLevel: 1,
            createdOnTurn: 2,
            ageTurns: 0,
          },
          {
            id: 'oz-north-how-fresh',
            sourceUnitId: 'north-howitzer',
            unitClass: 'howitzer',
            center: { x: -30, z: -60 },
            radiusMeters: 36,
            lockLevel: 1,
            createdOnTurn: 2,
            ageTurns: 0,
          },
        ],
      },
      impactContacts: {
        north: [],
        south: [
          {
            id: 'ic-north-how-deduced',
            position: { x: -45, y: 0, z: -75 },
            hitBand: 'direct',
            createdOnTurn: 1,
            ageTurns: 1,
            affectedUnitIds: ['north-howitzer'],
          },
        ],
      },
    });
    const deductionEngine = restoreMatch(deductionSnap);
    const deductionAi = createAiCommander({ side: 'south', difficulty: 'veteran', seed: 4040 });
    deductionAi.playTurn(deductionEngine);
    const deductionIncoming = deductionEngine.getIncomingTimeline('north')!;
    const deductionImpacts = deductionIncoming.events.filter(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted' && !e.outOfBounds,
    );
    // One gun fires, on the deduced contact, and the last Pip hides it.
    const [deductionShooter, ...otherShooters] = deductionEngine
      .getFactionView('south')
      .friendlyUnits.filter((u) => u.lastFiredPosition !== null);
    expect(otherShooters).toEqual([]);
    expect(deductionImpacts).toHaveLength(UNIT_PROFILES[deductionShooter!.unitClass].salvoCount);
    const mean = (axis: 'x' | 'z') =>
      deductionImpacts.reduce((sum, e) => sum + e.position[axis], 0) / deductionImpacts.length;
    expect(Math.hypot(mean('x') - -45, mean('z') - -75)).toBeLessThan(8);
    expect(deductionShooter!.lockResetCleared).toBe(true);

    // 2. Role-matched ordnance on a Fresh Howitzer Origin Zone in range: the Howitzer answers a tight
    //    zone, an MLRS Salvo saturates a wide one, and a Pip left over pays for a Scoot either way.
    //    The Veteran's extra worth on a Salvo (issue #135) makes it spend a full rack on either.
    const { salvoWorth } = AI_DIFFICULTY_PRESETS.veteran;
    for (const { radiusMeters, worth, unitClass } of [
      { radiusMeters: 10, worth: 1, unitClass: 'howitzer' },
      { radiusMeters: 10, worth: salvoWorth, unitClass: 'mlrs' },
      { radiusMeters: 36, worth: salvoWorth, unitClass: 'mlrs' },
    ] as const) {
      const roleSnap = createCustomFlatSnapshot({
        turnNumber: 2,
        activeSide: 'south',
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
        deploymentZones: { north: null, south: null },
        originZones: {
          north: [],
          south: [
            {
              id: 'oz-how',
              sourceUnitId: 'north-howitzer',
              unitClass: 'howitzer',
              center: { x: -20, z: -70 },
              radiusMeters,
              lockLevel: 1,
              createdOnTurn: 2,
              ageTurns: 0,
            },
          ],
        },
      });
      const roleEngine = restoreMatch(roleSnap);
      const roleAi = createAiCommander({ side: 'south', difficulty: 'veteran', seed: 4040 });
      const played = withRules({ aiDifficulty: { veteran: { salvoWorth: worth } } }, () =>
        roleAi.playTurn(roleEngine),
      );
      expect(played).toEqual({ acted: true, fired: true, scooted: true, reloaded: false, overclocked: false, firedChaff: false });
      const roleIncoming = roleEngine.getIncomingTimeline('north')!;
      const roleLaunches = roleIncoming.events.filter(
        (e): e is MaskedProjectileLaunchedEvent =>
          e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
      );
      expect(roleLaunches).toHaveLength(UNIT_PROFILES[unitClass].salvoCount);
      expect(roleLaunches.every((l) => l.unitClass === unitClass)).toBe(true);
      expect(roleIncoming.events.some((e) => e.type === 'unit_moved')).toBe(false);
      const shooter = roleEngine
        .getFactionView('south')
        .friendlyUnits.find((u) => u.id === `south-${unitClass}`)!;
      expect(shooter.lockResetCleared).toBe(true);
      expect(shooter.needsReload).toBe(unitClass === 'mlrs');
    }

    // 3. A solo MLRS with an empty rack and nothing to shoot at reloads and scoots, unseen and unheard
    const soloMlrsSnap = createCustomFlatSnapshot({
      turnNumber: 3,
      activeSide: 'south',
      wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
      units: [
        {
          id: 'north-howitzer',
          side: 'north',
          unitClass: 'howitzer',
          x: -26,
          z: -80,
          hp: 100,
          remainingBudgetMeters: 0,
          needsReload: false,
          isPinned: false,
          fireActionSpent: false,
          counterBatteryLockLevel: 1,
          lastFiredPosition: null,
          destroyedOnTurn: null,
        },
        {
          id: 'north-mlrs',
          side: 'north',
          unitClass: 'mlrs',
          x: 26,
          z: -68,
          hp: 70,
          remainingBudgetMeters: 0,
          needsReload: false,
          isPinned: false,
          fireActionSpent: false,
          counterBatteryLockLevel: 1,
          lastFiredPosition: null,
          destroyedOnTurn: null,
        },
        {
          id: 'south-howitzer',
          side: 'south',
          unitClass: 'howitzer',
          x: 26,
          z: 80,
          hp: 0,
          remainingBudgetMeters: 0,
          needsReload: false,
          isPinned: false,
          fireActionSpent: false,
          counterBatteryLockLevel: 1,
          lastFiredPosition: null,
          destroyedOnTurn: 2,
        },
        {
          id: 'south-mlrs',
          side: 'south',
          unitClass: 'mlrs',
          x: -26,
          z: 68,
          hp: 70,
          remainingBudgetMeters: 0,
          needsReload: true,
          isPinned: false,
          fireActionSpent: false,
          counterBatteryLockLevel: 1,
          lastFiredPosition: { x: -26, z: 68 },
          destroyedOnTurn: null,
        },
      ],
    });
    const soloEngine = restoreMatch(soloMlrsSnap);
    const soloAi = createAiCommander({ side: 'south', difficulty: 'standard', seed: 4040 });
    const soloView = soloEngine.getFactionView('south');
    const soloSummary = soloAi.playTurn(soloEngine);
    expect(soloSummary).toEqual({ acted: true, fired: false, scooted: true, reloaded: true, overclocked: false, firedChaff: false });
    expect(diagnoseAiHoldFire(soloView, 'standard', soloSummary)).toBe('no_intel');
    const soloIncoming = soloEngine.getIncomingTimeline('north')!;
    const heldEvt = soloIncoming.events.find(
      (e): e is TurnHeldFireEvent => e.type === 'turn_held_fire',
    );
    expect(heldEvt).toBeDefined();
    expect(heldEvt!.side).toBe('south');
    expect(heldEvt!.durationSec).toBeCloseTo(TIMELINE_CONFIG.heldFireBeatSec, 5);
    expect(soloIncoming.events.map((e) => e.type)).toEqual(['turn_held_fire', 'turn_ended']);

    const soloMlrsAfter = soloEngine
      .getFactionView('south')
      .friendlyUnits.find((u) => u.id === 'south-mlrs')!;
    expect(
      Math.hypot(soloMlrsAfter.position.x - -26, soloMlrsAfter.position.z - 68),
    ).toBeGreaterThanOrEqual(UNIT_PROFILES.mlrs.scootClearanceDistanceMeters - 1e-3);
    expect(soloMlrsAfter.needsReload).toBe(false);

    // 4. Snapshot export/restore parity preserves MatchEngine + AiCommander memory & PRNG deterministically
    const snapBefore = JSON.parse(JSON.stringify(deductionEngine.exportSnapshot())) as MatchSnapshot;
    const aiSnapBefore = JSON.parse(
      JSON.stringify(deductionAi.exportSnapshot()),
    ) as AiCommanderSnapshot;
    const restoredA = restoreMatch(snapBefore);
    const restoredB = restoreMatch(JSON.parse(JSON.stringify(snapBefore)) as MatchSnapshot);
    const restoredAiA = restoreAiCommander(aiSnapBefore);
    const restoredAiB = restoreAiCommander(
      JSON.parse(JSON.stringify(aiSnapBefore)) as AiCommanderSnapshot,
    );
    restoredA.dispatch('north', { type: 'end_turn' });
    restoredB.dispatch('north', { type: 'end_turn' });
    expect(restoredAiA.playTurn(restoredA)).toEqual(restoredAiB.playTurn(restoredB));
    expect(restoredA.getIncomingTimeline('north')).toEqual(restoredB.getIncomingTimeline('north'));
    expect(restoredA.exportSnapshot().prngState).toEqual(restoredB.exportSnapshot().prngState);
    expect(restoredAiA.exportSnapshot()).toEqual(restoredAiB.exportSnapshot());
  });

  it('names a deliberate hold apart from a turn it could not shoot on (#111)', () => {
    const zone = {
      id: 'oz-north-mlrs',
      sourceUnitId: 'north-mlrs',
      unitClass: 'mlrs',
      center: { x: 20, z: -68 },
      radiusMeters: 15,
      lockLevel: 1,
      createdOnTurn: 2,
      ageTurns: 0,
    };
    const engine = restoreMatch(
      createCustomFlatSnapshot({
        turnNumber: 2,
        activeSide: 'south',
        remainingCommandPips: 3,
        originZones: { north: [], south: [zone] },
      }),
    );
    const view = engine.getFactionView('south');
    expect(diagnoseAiHoldFire(view, 'standard', { reloaded: true, overclocked: false, firedChaff: false })).toBe('chose_reload');
    expect(diagnoseAiHoldFire(view, 'standard', { reloaded: false, overclocked: false, firedChaff: false })).toBe('chose_scoot');
    const blind = createMatch({ seed: 4040, flatTerrain: true }).getFactionView('south');
    expect(diagnoseAiHoldFire(blind, 'standard', { reloaded: true, overclocked: false, firedChaff: false })).toBe('no_intel');
  });

  it.each(ALL_PRESETS)(
    'plays only legal turns of three Pips or fewer, and uses every kind of action on %s (#111)',
    (preset) => {
      const seen = new Set<string>();
      // Veteran Overclocks on about 1 turn in 100, so play on until every kind has turned up.
      for (let seed = 11; seed <= 13 || (seen.size < 4 && seed <= 50); seed += 1) {
        const engine = createMatch({ seed });
        let pipsSpent = 0;
        const checked: typeof engine = {
          ...engine,
          dispatch: (side, command) => {
            const before = engine.getFactionView(side).remainingCommandPips;
            const result = engine.dispatch(side, command);
            expect(result.ok, `${preset} seed ${seed}: ${command.type}`).toBe(true);
            if (command.type !== 'end_turn' && result.ok) {
              seen.add(command.type);
              pipsSpent += before - result.view.remainingCommandPips;
            }
            return result;
          },
        };
        const ais = (['north', 'south'] as const).map((side) =>
          createAiCommander({ side, difficulty: preset, seed }),
        );
        for (let turn = 0; turn < 40 && engine.isMatchOver() === null; turn += 1) {
          pipsSpent = 0;
          ais[turn % 2]!.playTurn(checked);
          expect(pipsSpent).toBeLessThanOrEqual(3);
        }
      }
      expect([...seen].sort()).toEqual(['fire', 'move', 'overclock_radar', 'reload']);
    },
  );

  it('MULTI-TURN DETERMINISTIC SOAK across Recruit, Standard, and Veteran: 100% legal actions, zero AI friendly-fire breaches, TurnHeldFire verified, and zero Fog of War leakage', () => {
    const archetypes = ['central_ridge_passes', 'twin_ridges_valley', 'rolling_highlands'] as const;
    let totalAiTurns = 0;
    let totalAiFires = 0;
    let totalAiScoots = 0;
    let totalAiFriendlyFireDamage = 0;

    for (const preset of ALL_PRESETS) {
      for (let seedIdx = 0; seedIdx < archetypes.length; seedIdx += 1) {
        const archetype = archetypes[seedIdx]!;
        const seed = 4000 + seedIdx * 100 + ALL_PRESETS.indexOf(preset) * 17;
        const engine = createMatch({ seed, archetype });
        const southAi = createAiCommander({ side: 'south', difficulty: preset, seed });

        for (let turn = 0; turn < 10; turn += 1) {
          if (engine.isMatchOver() !== null) break;

          const nView = engine.getFactionView('north');
          const shooter = nView.friendlyUnits.find(
            (u) => !u.destroyed && u.unitClass !== 'radar' && u.needsReload === false,
          );
          const target2d =
            nView.intel.impactContacts[0]?.position ??
            nView.intel.originZones[0]?.center ??
            nView.intel.deploymentZone?.center ??
            null;

          if (shooter && target2d && turn % 2 === 0) {
            const solved = solveAimForTarget(
              nView,
              shooter.id,
              { x: target2d.x, y: 15, z: target2d.z },
              55,
            );
            if (solved.reachable) {
              const fireRes = engine.dispatch('north', {
                type: 'fire',
                unitId: shooter.id,
                aim: {
                  azimuthDeg: solved.azimuthDeg,
                  elevationDeg: 55,
                  powerPct: solved.powerPct,
                },
              });
              expect(fireRes.ok).toBe(true);
            }
          }

          if (engine.isMatchOver() !== null) break;
          const endRes = engine.dispatch('north', { type: 'end_turn' });
          expect(endRes.ok).toBe(true);

          const preAiView = engine.getFactionView('south');
          const preAiHp = new Map(preAiView.friendlyUnits.map((u) => [u.id, u.hp]));
          const preAiPos = new Map(
            preAiView.friendlyUnits.map((u) => [u.id, { x: u.position.x, z: u.position.z }]),
          );

          const summary = southAi.playTurn(engine);
          expect(summary.acted).toBe(true);
          const incoming = engine.getIncomingTimeline('north')!;
          expect(incoming).not.toBeNull();
          totalAiTurns += 1;

          // ADR-0001: NEVER emit South UnitMovedEvent or unmasked visible launches into North incoming timeline!
          expect(incoming.events.some((e) => e.type === 'unit_moved')).toBe(false);
          expect(
            incoming.events.some(
              (e) => e.type === 'projectile_launched' && e.visibility === 'visible',
            ),
          ).toBe(false);

          const maskedLaunches = incoming.events.filter(
            (e): e is MaskedProjectileLaunchedEvent =>
              e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
          );
          const heldEvt = incoming.events.find(
            (e): e is TurnHeldFireEvent => e.type === 'turn_held_fire',
          );

          if (maskedLaunches.length > 0) {
            totalAiFires += 1;
            const beat = incoming.events.find((e): e is TurnBeatEvent => e.type === 'turn_beat');
            expect(beat).toBeDefined();
            expect(beat!.durationSec).toBeCloseTo(TIMELINE_CONFIG.preFireBeatSec, 5);
            for (const m of maskedLaunches) {
              expect(m.entryVelocity.y).toBeLessThan(0);
            }
          } else {
            expect(heldEvt).toBeDefined();
            expect(heldEvt!.durationSec).toBeCloseTo(TIMELINE_CONFIG.heldFireBeatSec, 5);
          }

          const postAiView = engine.getFactionView('south');
          for (const unit of postAiView.friendlyUnits) {
            const beforeHp = preAiHp.get(unit.id) ?? unit.maxHp;
            const dmgToSelfOrSibling = beforeHp - unit.hp;
            totalAiFriendlyFireDamage += Math.max(0, dmgToSelfOrSibling);
            expect(dmgToSelfOrSibling, `AI dealt friendly fire on ${preset} seed=${seed} turn=${turn}`).toBe(0);

            if (!unit.destroyed) {
              expect(unit.position.x).toBeGreaterThanOrEqual(BATTLEFIELD_CONFIG.playableMinCoord);
              expect(unit.position.x).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.playableMaxCoord);
              expect(unit.position.z).toBeGreaterThanOrEqual(BATTLEFIELD_CONFIG.playableMinCoord);
              expect(unit.position.z).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.playableMaxCoord);

              const prev = preAiPos.get(unit.id)!;
              if (Math.hypot(unit.position.x - prev.x, unit.position.z - prev.z) > 1.0) {
                totalAiScoots += 1;
              }
            }
          }
        }
      }
    }

    expect(totalAiTurns).toBeGreaterThanOrEqual(45);
    expect(totalAiFires).toBeGreaterThanOrEqual(35);
    expect(totalAiScoots).toBeGreaterThanOrEqual(15);
    expect(totalAiFriendlyFireDamage).toBe(0);
  });
});
