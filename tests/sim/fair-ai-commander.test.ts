import { describe, expect, it } from 'vitest';
import {
  AI_DIFFICULTY_PRESETS,
  BATTLEFIELD_CONFIG,
  UNIT_PROFILES,
  type AiHeldFireEvent,
  type DifficultyPreset,
  type JsonObject,
  type MaskedProjectileLaunchedEvent,
  type MatchSnapshot,
  type ProjectileImpactedEvent,
  type TurnBeatEvent,
} from '../../src/contracts/sim';
import { createMatch, diagnoseAiHoldFire, restoreMatch, solveAimForTarget } from '../../src/sim';

const ALL_PRESETS: readonly DifficultyPreset[] = ['recruit', 'standard', 'veteran'];

function createCustomFlatSnapshot(overrides: JsonObject, difficulty: DifficultyPreset = 'standard'): MatchSnapshot {
  const base = createMatch({ seed: 4040, difficulty, flatTerrain: true });
  const snap = JSON.parse(JSON.stringify(base.exportSnapshot())) as MatchSnapshot;
  return {
    ...snap,
    difficulty,
    state: {
      ...snap.state,
      ...overrides,
    },
  };
}

describe('Fair AI Commander (Recruit / Standard / Veteran), Non-Interference & Soak (public src/sim seam, #40)', () => {
  it('NON-INTERFERENCE FOG-OF-WAR TEST: identical FactionView(ai), aiMemory, and sfc32 PRNG with relocated hidden player Units produce bit-for-bit identical AI decisions across Recruit, Standard, and Veteran', () => {
    for (const preset of ALL_PRESETS) {
      const base = createMatch({
        seed: 4001,
        difficulty: preset,
        archetype: 'central_ridge_passes',
      });

      // Play 1 player turn (fire Howitzer so AI has a Fresh Origin Zone + cleared Deployment Zone)
      const pView = base.getFactionView('player');
      const dz = pView.intel.deploymentZone!;
      const solved = solveAimForTarget(
        pView,
        'player-howitzer',
        { x: dz.center.x, y: 12, z: dz.center.z },
        45,
      );
      base.dispatch({
        type: 'fire',
        unitId: 'player-howitzer',
        aim: { azimuthDeg: solved.azimuthDeg, elevationDeg: 45, powerPct: solved.powerPct },
      });
      base.dispatch({ type: 'end_turn' });

      // Populate deterministic AI epistemic memory prior to snapshot fork
      const snapA = JSON.parse(JSON.stringify(base.exportSnapshot())) as MatchSnapshot;
      const stateA = snapA.state as Record<string, unknown>;
      stateA.aiMemory = {
        // One undated probe (older snapshots) and one dated probe that scoot prediction may use (#75)
        probedEmptySpots: [
          { x: -18, z: -66 },
          { x: 14, z: -74, turnNumber: 1, clearRadiusMeters: 18 },
        ],
        lastScootDirByUnit: {
          'ai-howitzer': { x: 1, z: 0 },
        },
      };

      // Fork snapB with bit-identical FactionView('ai'), aiMemory, and prngState,
      // but relocate BOTH hidden living player Units to completely different coordinates!
      const snapB = JSON.parse(JSON.stringify(snapA)) as MatchSnapshot;
      const unitsB = (snapB.state as Record<string, unknown>).units as Array<{
        id: string;
        side: string;
        x: number;
        z: number;
      }>;
      for (const u of unitsB) {
        if (u.side === 'player') {
          // Relocate far away to corners so neither snapshot's hidden player unit is struck
          u.x = u.id === 'player-howitzer' ? -105 : 105;
          u.z = -105;
        }
      }
      // Also move snapA player units to a different safe pair of spots so neither snapshot triggers a hit-delta
      // (the AI's shots this turn land around x in [-82, -48], z in [-112, -96], so keep clear of its Splash radius)
      const unitsA = stateA.units as Array<{ id: string; side: string; x: number; z: number }>;
      for (const u of unitsA) {
        if (u.side === 'player') {
          u.x = u.id === 'player-howitzer' ? -100 : 92;
          u.z = u.id === 'player-howitzer' ? -50 : -102;
        }
      }

      const engineA = restoreMatch(snapA);
      const engineB = restoreMatch(snapB);

      // Precondition: FactionView('ai') and PRNG state are bit-for-bit identical before stepping AI
      expect(engineA.getFactionView('ai')).toEqual(engineB.getFactionView('ai'));
      expect(engineA.exportSnapshot().prngState).toEqual(engineB.exportSnapshot().prngState);

      const resA = engineA.stepAiTurn();
      const resB = engineB.stepAiTurn();

      // Bit-for-bit identical player-facing timeline (launches, entry positions/velocities, impacts, Origin Zones, beats)
      expect(resA.timeline).toEqual(resB.timeline);

      // Bit-for-bit identical AI unit states (chosen activated Unit, pre/post-fire Scoot coords, budgets, lock levels)
      expect(engineA.getFactionView('ai').friendlyUnits).toEqual(
        engineB.getFactionView('ai').friendlyUnits,
      );

      // Bit-for-bit identical post-turn PRNG state and serialized AI epistemic memory
      const postSnapA = engineA.exportSnapshot();
      const postSnapB = engineB.exportSnapshot();
      expect(postSnapA.prngState).toEqual(postSnapB.prngState);
      expect((postSnapA.state as Record<string, unknown>).aiMemory).toEqual(
        (postSnapB.state as Record<string, unknown>).aiMemory,
      );
    }
  });

  it('records each clean miss with its round and cleared radius, and keeps both through a snapshot (#75)', () => {
    const engine = createMatch({ seed: 4040, difficulty: 'veteran' });
    const pView = engine.getFactionView('player');
    const dz = pView.intel.deploymentZone!;
    const solved = solveAimForTarget(
      pView,
      'player-howitzer',
      { x: dz.center.x, y: 12, z: dz.center.z },
      45,
    );
    engine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: { azimuthDeg: solved.azimuthDeg, elevationDeg: 45, powerPct: solved.powerPct },
    });
    engine.dispatch({ type: 'end_turn' });

    // Park the player Units in a far corner so the AI's shot is a clean miss whatever it aims at.
    const snap = JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot;
    const units = (snap.state as Record<string, unknown>).units as Array<{
      id: string;
      side: string;
      x: number;
      z: number;
    }>;
    for (const u of units) {
      if (u.side === 'player') {
        u.x = u.id === 'player-howitzer' ? 108 : 100;
        u.z = 108;
      }
    }
    const restored = restoreMatch(snap);
    const { timeline } = restored.stepAiTurn();
    expect(timeline.events.some((e) => e.type === 'ai_held_fire')).toBe(false);

    const after = restored.exportSnapshot();
    const memory = (after.state as Record<string, unknown>).aiMemory as {
      probedEmptySpots: Array<{ x: number; z: number; turnNumber?: number; clearRadiusMeters?: number }>;
    };
    expect(memory.probedEmptySpots).toHaveLength(1);
    const probe = memory.probedEmptySpots[0]!;
    expect(probe.turnNumber).toBe(1);
    expect([
      UNIT_PROFILES.howitzer.splashRadiusMeters,
      UNIT_PROFILES.mlrs.splashRadiusMeters,
    ]).toContain(probe.clearRadiusMeters);

    // Round trip keeps the new fields; a probe from an older snapshot (no fields) still restores.
    const roundTrip = restoreMatch(JSON.parse(JSON.stringify(after)) as MatchSnapshot).exportSnapshot();
    expect((roundTrip.state as Record<string, unknown>).aiMemory).toEqual(memory);

    const legacy = JSON.parse(JSON.stringify(after)) as MatchSnapshot;
    (legacy.state as Record<string, unknown>).aiMemory = {
      probedEmptySpots: [{ x: probe.x, z: probe.z }],
      lastScootDirByUnit: {},
    };
    const legacyMemory = (restoreMatch(legacy).exportSnapshot().state as Record<string, unknown>)
      .aiMemory as typeof memory;
    expect(legacyMemory.probedEmptySpots).toEqual([{ x: probe.x, z: probe.z }]);
  });

  it('diagnoses a held-fire turn with a ready Unit and no Battlefield Intel as no_intel (#74)', () => {
    const snap = createCustomFlatSnapshot({
      turnNumber: 2,
      activeSide: 'ai',
      deploymentZones: { player: null, ai: null },
      originZones: { player: [], ai: [] },
      impactContacts: { player: [], ai: [] },
    });
    const engine = restoreMatch(snap);
    const aiView = engine.getFactionView('ai');
    expect(aiView.friendlyUnits.some((u) => !u.destroyed && u.reloadCooldownTurns === 0)).toBe(true);
    expect(diagnoseAiHoldFire(aiView)).toBe('no_intel');
    expect(engine.stepAiTurn().timeline.events.some((e) => e.type === 'ai_held_fire')).toBe(true);
  });

  it('implements cross-turn Activation deduction, role-matched Howitzer/MLRS selection, solo-MLRS Reload Cooldown Scoot + AiHeldFire, and snapshot memory parity', () => {
    // 1. Cross-turn Activation deduction on Standard/Veteran:
    // AI has an Impact Contact at (-45, -75) from Turn 1 (age 1) AND a Fresh Origin Zone at (+45, -60) (age 0).
    // Because the player fired from (+45, -60), the unit at (-45, -75) could NOT have activated/scooted!
    // Veteran AI MUST prioritize the deduced Impact Contact at (-45, -75) with its Howitzer!
    const deductionSnap = createCustomFlatSnapshot(
      {
        turnNumber: 2,
        activeSide: 'ai',
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
        deploymentZones: { player: null, ai: null },
        originZones: {
          player: [],
          ai: [
            {
              id: 'oz-player-mlrs-fresh',
              sourceUnitId: 'player-mlrs',
              unitClass: 'mlrs',
              center: { x: 45, z: -60 },
              radiusMeters: 15,
              lockLevel: 1,
              createdOnTurn: 2,
              ageTurns: 0,
            },
          ],
        },
        impactContacts: {
          player: [],
          ai: [
            {
              id: 'ic-player-how-deduced',
              position: { x: -45, y: 0, z: -75 },
              hitBand: 'direct',
              createdOnTurn: 1,
              ageTurns: 1,
              affectedUnitIds: ['player-howitzer'],
            },
          ],
        },
      },
      'veteran',
    );
    const deductionEngine = restoreMatch(deductionSnap);
    const deductionRes = deductionEngine.stepAiTurn();
    const deductionImpacts = deductionRes.timeline.events.filter(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted' && !e.outOfBounds,
    );
    expect(deductionImpacts).toHaveLength(1); // Role-matched: Howitzer single pinpoint shell
    expect(deductionImpacts[0]!.ordnanceType).toBe('howitzer_shell_155mm');
    // Landed tightly near (-45, -75), NOT at the Fresh Origin Zone (+45, -60)!
    expect(Math.hypot(deductionImpacts[0]!.position.x - -45, deductionImpacts[0]!.position.z - -75)).toBeLessThan(8);

    // 2. Role-matched MLRS saturation on a wide Fresh Howitzer Origin Zone in range (Standard preset)
    const saturationSnap = createCustomFlatSnapshot(
      {
        turnNumber: 2,
        activeSide: 'ai',
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
        deploymentZones: { player: null, ai: null },
        originZones: {
          player: [],
          ai: [
            {
              id: 'oz-wide-how',
              sourceUnitId: 'player-howitzer',
              unitClass: 'howitzer',
              center: { x: -20, z: -70 },
              radiusMeters: 36,
              lockLevel: 1,
              createdOnTurn: 2,
              ageTurns: 0,
            },
          ],
        },
      },
      'standard',
    );
    const saturationEngine = restoreMatch(saturationSnap);
    const satRes = saturationEngine.stepAiTurn();
    const satLaunches = satRes.timeline.events.filter(
      (e): e is MaskedProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
    );
    expect(satLaunches).toHaveLength(UNIT_PROFILES.mlrs.salvoCount);
    expect(satLaunches.every((l) => l.unitClass === 'mlrs')).toBe(true);
    // Silent post-fire Scoot cleared >= 24 m lock-reset ring without leaking UnitMovedEvent to player!
    expect(satRes.timeline.events.some((e) => e.type === 'unit_moved')).toBe(false);
    const aiMlrsPost = saturationEngine
      .getFactionView('ai')
      .friendlyUnits.find((u) => u.id === 'ai-mlrs')!;
    expect(aiMlrsPost.lockResetCleared).toBe(true);
    expect(aiMlrsPost.reloadCooldownTurns).toBe(1);

    // 3. Solo-MLRS on passive Reload Cooldown executes silent repositioning Scoot and emits AiHeldFire (~1.0-1.5s)
    const soloMlrsSnap = createCustomFlatSnapshot(
      {
        turnNumber: 3,
        activeSide: 'ai',
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
        units: [
          {
            id: 'player-howitzer',
            side: 'player',
            unitClass: 'howitzer',
            x: -26,
            z: -80,
            hp: 100,
            remainingBudgetMeters: UNIT_PROFILES.howitzer.movementBudgetMeters,
            reloadCooldownTurns: 0,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: null,
          },
          {
            id: 'player-mlrs',
            side: 'player',
            unitClass: 'mlrs',
            x: 26,
            z: -68,
            hp: 70,
            remainingBudgetMeters: UNIT_PROFILES.mlrs.movementBudgetMeters,
            reloadCooldownTurns: 0,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: null,
          },
          {
            id: 'ai-howitzer',
            side: 'ai',
            unitClass: 'howitzer',
            x: 26,
            z: 80,
            hp: 0,
            remainingBudgetMeters: 0,
            reloadCooldownTurns: 0,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: 2,
          },
          {
            id: 'ai-mlrs',
            side: 'ai',
            unitClass: 'mlrs',
            x: -26,
            z: 68,
            hp: 70,
            remainingBudgetMeters: UNIT_PROFILES.mlrs.movementBudgetMeters,
            reloadCooldownTurns: 1,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: { x: -26, z: 68 },
            destroyedOnTurn: null,
          },
        ],
      },
      'standard',
    );
    const soloEngine = restoreMatch(soloMlrsSnap);
    // #74: the harness diagnostic classifies this turn as the deliberate Scoot-only kind.
    expect(diagnoseAiHoldFire(soloEngine.getFactionView('ai'))).toBe('reloading');
    const soloRes = soloEngine.stepAiTurn();
    const heldEvt = soloRes.timeline.events.find(
      (e): e is AiHeldFireEvent => e.type === 'ai_held_fire',
    );
    expect(heldEvt).toBeDefined();
    expect(heldEvt!.durationSec).toBeGreaterThanOrEqual(1.0);
    expect(heldEvt!.durationSec).toBeLessThanOrEqual(1.5);
    expect(soloRes.timeline.events.some((e) => e.type === 'unit_moved')).toBe(false);

    // Solo MLRS silently repositioned past its 24m clearance ring AND cleared Reload Cooldown passively
    const soloMlrsAfter = soloEngine
      .getFactionView('ai')
      .friendlyUnits.find((u) => u.id === 'ai-mlrs')!;
    expect(Math.hypot(soloMlrsAfter.position.x - -26, soloMlrsAfter.position.z - 68)).toBeGreaterThanOrEqual(24 - 1e-3);
    expect(soloMlrsAfter.reloadCooldownTurns).toBe(0);

    // 4. Snapshot export/restore parity preserves AI epistemic memory & PRNG state deterministically
    const snapBefore = JSON.parse(JSON.stringify(saturationEngine.exportSnapshot())) as MatchSnapshot;
    const restoredA = restoreMatch(snapBefore);
    const restoredB = restoreMatch(JSON.parse(JSON.stringify(snapBefore)) as MatchSnapshot);
    restoredA.dispatch({ type: 'end_turn' });
    restoredB.dispatch({ type: 'end_turn' });
    expect(restoredA.stepAiTurn()).toEqual(restoredB.stepAiTurn());
    expect(restoredA.exportSnapshot().prngState).toEqual(restoredB.exportSnapshot().prngState);
    expect((restoredA.exportSnapshot().state as Record<string, unknown>).aiMemory).toEqual(
      (restoredB.exportSnapshot().state as Record<string, unknown>).aiMemory,
    );
  });

  it('MULTI-TURN DETERMINISTIC SOAK across Recruit, Standard, and Veteran: 100% legal actions, zero AI friendly-fire breaches, AiHeldFire verified, and zero Fog of War leakage', () => {
    const archetypes = ['central_ridge_passes', 'twin_ridges_valley', 'rolling_highlands'] as const;
    let totalAiTurns = 0;
    let totalAiFires = 0;
    let totalAiScoots = 0;
    let totalAiFriendlyFireDamage = 0;

    for (const preset of ALL_PRESETS) {
      for (let seedIdx = 0; seedIdx < archetypes.length; seedIdx += 1) {
        const archetype = archetypes[seedIdx]!;
        const seed = 4000 + seedIdx * 100 + ALL_PRESETS.indexOf(preset) * 17;
        const engine = createMatch({ seed, difficulty: preset, archetype });

        // Play up to 10 turns per preset x archetype (9 full multi-turn procedural matches = up to 90 turns)
        for (let turn = 0; turn < 10; turn += 1) {
          if (engine.isMatchOver() !== null) break;

          // Player takes a legal shot at best visible intel (or Deployment Zone) every other turn to create real counter-battery duels
          const pView = engine.getFactionView('player');
          const shooter = pView.friendlyUnits.find(
            (u) => !u.destroyed && u.reloadCooldownTurns === 0,
          );
          const target2d =
            pView.intel.impactContacts[0]?.position ??
            pView.intel.originZones[0]?.center ??
            pView.intel.deploymentZone?.center ??
            null;

          if (shooter && target2d && turn % 2 === 0) {
            const solved = solveAimForTarget(
              pView,
              shooter.id,
              { x: target2d.x, y: 15, z: target2d.z },
              55,
            );
            if (solved.reachable) {
              const fireRes = engine.dispatch({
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
          const endRes = engine.dispatch({ type: 'end_turn' });
          expect(endRes.ok).toBe(true);

          // Record pre-AI-turn AI HP & positions to verify ZERO AI friendly fire & measure post-fire Scoots
          const preAiView = engine.getFactionView('ai');
          const preAiHp = new Map(preAiView.friendlyUnits.map((u) => [u.id, u.hp]));
          const preAiPos = new Map(
            preAiView.friendlyUnits.map((u) => [u.id, { x: u.position.x, z: u.position.z }]),
          );

          const aiRes = engine.stepAiTurn();
          totalAiTurns += 1;

          // ADR-0001: NEVER emit AI UnitMovedEvent or unmasked visible launches into player timeline!
          expect(aiRes.timeline.events.some((e) => e.type === 'unit_moved')).toBe(false);
          expect(
            aiRes.timeline.events.some(
              (e) => e.type === 'projectile_launched' && e.visibility === 'visible',
            ),
          ).toBe(false);

          const maskedLaunches = aiRes.timeline.events.filter(
            (e): e is MaskedProjectileLaunchedEvent =>
              e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
          );
          const heldEvt = aiRes.timeline.events.find(
            (e): e is AiHeldFireEvent => e.type === 'ai_held_fire',
          );

          if (maskedLaunches.length > 0) {
            totalAiFires += 1;
            const beat = aiRes.timeline.events.find((e): e is TurnBeatEvent => e.type === 'turn_beat');
            expect(beat).toBeDefined();
            expect(beat!.durationSec).toBeCloseTo(AI_DIFFICULTY_PRESETS[preset].preFireBeatSec, 5);
            // Every masked incoming projectile must be strictly descending in its terminal window
            for (const m of maskedLaunches) {
              expect(m.entryVelocity.y).toBeLessThan(0);
            }
          } else {
            expect(heldEvt).toBeDefined();
            expect(heldEvt!.durationSec).toBeCloseTo(AI_DIFFICULTY_PRESETS[preset].heldFireBeatSec, 5);
          }

          // Verify ZERO AI friendly-fire / self-Splash damage and 100% playable-bound legal coordinates
          const postAiView = engine.getFactionView('ai');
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
