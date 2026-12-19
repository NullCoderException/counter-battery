import { describe, expect, it } from 'vitest';
import {
  BATTLEFIELD_CONFIG,
  COUNTER_BATTERY_CONFIG,
  UNIT_PROFILES,
  type DeploymentZoneClearedEvent,
  type MatchSnapshot,
  type OriginZonePlottedEvent,
  type UnitDestroyedEvent,
} from '../../src/contracts/sim';
import { createMatch, restoreMatch } from '../../src/sim';

function createFlatCounterBatteryMatch(options?: {
  playerHowPos?: { x: number; z: number };
  playerMlrsPos?: { x: number; z: number };
  aiHowPos?: { x: number; z: number };
  aiMlrsPos?: { x: number; z: number };
  aiHowHp?: number;
  aiMlrsHp?: number;
  withDeploymentZones?: boolean;
}) {
  const base = createMatch({ seed: 3901, flatTerrain: true });
  const snap = base.exportSnapshot();
  const pHow = options?.playerHowPos ?? { x: -26, z: -80 };
  const pMlrs = options?.playerMlrsPos ?? { x: 26, z: -68 };
  const aHow = options?.aiHowPos ?? { x: 26, z: 80 };
  const aMlrs = options?.aiMlrsPos ?? { x: -26, z: 68 };

  const nextSnap: MatchSnapshot = {
    ...snap,
    state: {
      ...snap.state,
      wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
      previousWind: null,
      deploymentZones: options?.withDeploymentZones
        ? {
            player: { id: 'dz-player', center: { x: 0, z: 74 }, radiusMeters: 60, createdOnTurn: 1 },
            ai: { id: 'dz-ai', center: { x: 0, z: -74 }, radiusMeters: 60, createdOnTurn: 1 },
          }
        : { player: null, ai: null },
      units: [
        {
          id: 'player-howitzer',
          side: 'player',
          unitClass: 'howitzer',
          x: pHow.x,
          z: pHow.z,
          hp: UNIT_PROFILES.howitzer.maxHp,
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
          x: pMlrs.x,
          z: pMlrs.z,
          hp: UNIT_PROFILES.mlrs.maxHp,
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
          x: aHow.x,
          z: aHow.z,
          hp: options?.aiHowHp ?? UNIT_PROFILES.howitzer.maxHp,
          remainingBudgetMeters: UNIT_PROFILES.howitzer.movementBudgetMeters,
          reloadCooldownTurns: 0,
          isPinned: false,
          fireActionSpent: false,
          counterBatteryLockLevel: 1,
          lastFiredPosition: null,
          destroyedOnTurn: null,
        },
        {
          id: 'ai-mlrs',
          side: 'ai',
          unitClass: 'mlrs',
          x: aMlrs.x,
          z: aMlrs.z,
          hp: options?.aiMlrsHp ?? UNIT_PROFILES.mlrs.maxHp,
          remainingBudgetMeters: UNIT_PROFILES.mlrs.movementBudgetMeters,
          reloadCooldownTurns: 0,
          isPinned: false,
          fireActionSpent: false,
          counterBatteryLockLevel: 1,
          lastFiredPosition: null,
          destroyedOnTurn: null,
        },
      ],
    },
  };
  return restoreMatch(nextSnap);
}

function solveZeroWindFlatAim(
  unitClass: 'howitzer' | 'mlrs',
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
) {
  const profile = UNIT_PROFILES[unitClass];
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  const range = Math.hypot(dx, dz);
  const speed = Math.sqrt(range * 20);
  const azimuthDeg = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360;
  const powerPct =
    ((speed - profile.minMuzzleSpeedMetersPerSec) /
      (profile.maxMuzzleSpeedMetersPerSec - profile.minMuzzleSpeedMetersPerSec)) *
    100;
  return { azimuthDeg, elevationDeg: 45, powerPct };
}

describe('Manual Counter-Battery Radar & 3-level Lock tightening (public src/sim seam, #39)', () => {
  it('plots a playable-clamped circular Origin Zone strictly containing true firing coordinate even on out-of-bounds fire, replaces prior zone, and clears opposing Deployment Zone on first contact', () => {
    // Place player Howitzer near NW corner (-108, -108) to exercise playable-bound clamping too
    const engine = createFlatCounterBatteryMatch({
      playerHowPos: { x: -108, z: -108 },
      withDeploymentZones: true,
    });

    expect(engine.getFactionView('ai').intel.deploymentZone).not.toBeNull();
    expect(engine.getFactionView('ai').intel.originZones).toHaveLength(0);

    // Fire deliberately OUT OF BOUNDS (North-West at 100% power)
    const oobShot = engine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: { azimuthDeg: 315, elevationDeg: 45, powerPct: 100 },
    });
    expect(oobShot.ok).toBe(true);
    if (!oobShot.ok) return;

    // ADR-0002: Active shooter NEVER sees opponent's offset Origin Zone in their own FactionView or timeline
    expect(oobShot.view.intel.originZones).toHaveLength(0);
    expect(oobShot.timeline.events.some((e) => e.type === 'origin_zone_plotted')).toBe(false);
    expect(oobShot.timeline.events.some((e) => e.type === 'deployment_zone_cleared')).toBe(false);

    // Shooter sees ONLY their own true firing coordinate and scoot-clearance radius
    const shooterView = oobShot.view.friendlyUnits.find((u) => u.id === 'player-howitzer')!;
    expect(shooterView.lastFiredPosition).toEqual({ x: -108, z: -108 });
    expect(shooterView.scootClearanceRadiusMeters).toBe(
      UNIT_PROFILES.howitzer.scootClearanceDistanceMeters,
    );
    expect(shooterView.lockResetCleared).toBe(false);
    expect(shooterView.counterBatteryLockLevel).toBe(1);

    // Opposing FactionView('ai') receives playable-clamped Origin Zone strictly containing (-108, -108)
    // and immediately clears Turn 1 Deployment Zone!
    const aiView1 = engine.getFactionView('ai');
    expect(aiView1.intel.deploymentZone).toBeNull();
    expect(aiView1.intel.originZones).toHaveLength(1);
    const oz1 = aiView1.intel.originZones[0]!;
    expect(oz1.sourceUnitId).toBe('player-howitzer');
    expect(oz1.unitClass).toBe('howitzer');
    expect(oz1.lockLevel).toBe(1);
    expect(oz1.radiusMeters).toBeCloseTo(36, 5);
    expect(oz1.ageTurns).toBe(0);
    expect(oz1.freshness).toBe('fresh');
    expect(oz1.center.x).toBeGreaterThanOrEqual(BATTLEFIELD_CONFIG.playableMinCoord);
    expect(oz1.center.x).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.playableMaxCoord);
    expect(oz1.center.z).toBeGreaterThanOrEqual(BATTLEFIELD_CONFIG.playableMinCoord);
    expect(oz1.center.z).toBeLessThanOrEqual(BATTLEFIELD_CONFIG.playableMaxCoord);
    expect(Math.hypot(oz1.center.x - -108, oz1.center.z - -108)).toBeLessThan(oz1.radiusMeters);

    // Step AI turn on procedural map -> player receives OriginZonePlotted + DeploymentZoneCleared on masked timeline
    const procEngine = createMatch({ seed: 39, archetype: 'central_ridge_passes' });
    expect(procEngine.getFactionView('player').intel.deploymentZone).not.toBeNull();
    procEngine.dispatch({ type: 'end_turn' });
    const aiTurn = procEngine.stepAiTurn();

    const ozEvent = aiTurn.timeline.events.find(
      (e): e is OriginZonePlottedEvent => e.type === 'origin_zone_plotted',
    );
    const dzClearedEvent = aiTurn.timeline.events.find(
      (e): e is DeploymentZoneClearedEvent => e.type === 'deployment_zone_cleared',
    );
    expect(ozEvent).toBeDefined();
    expect(dzClearedEvent).toBeDefined();
    expect(aiTurn.view.intel.deploymentZone).toBeNull();
    expect(aiTurn.view.intel.originZones).toHaveLength(1);
    expect(aiTurn.view.intel.originZones[0]!.id).toBe(ozEvent!.intel.id);
    expect(aiTurn.view.intel.originZones[0]!.ageTurns).toBe(0);
    expect(aiTurn.view.intel.originZones[0]!.freshness).toBe('fresh');

    // Verify AI's true launch coordinate is strictly inside the plotted Origin Zone
    const aiUnit = procEngine
      .getFactionView('ai')
      .friendlyUnits.find((u) => u.id === ozEvent!.intel.sourceUnitId)!;
    const dist = Math.hypot(
      ozEvent!.intel.center.x - aiUnit.lastFiredPosition!.x,
      ozEvent!.intel.center.z - aiUnit.lastFiredPosition!.z,
    );
    expect(dist).toBeLessThan(ozEvent!.intel.radiusMeters);
  });

  it('tightens 3-level Counter-Battery Lock (100% -> 65% -> 40% with 6m floor) for Howitzer and MLRS, never resets while idle, and resets spatially only at >= 50% Movement Budget', () => {
    // Keep AI battery out of firing range in the SE corner so player's stationary lock-progression test
    // isn't interrupted by incoming counter-battery Craters or destruction while testing L1 -> L2 -> L3 -> L1
    let engine = createFlatCounterBatteryMatch({
      playerHowPos: { x: 0, z: -80 },
      playerMlrsPos: { x: 50, z: -70 },
      aiHowPos: { x: -108, z: 108 },
      aiMlrsPos: { x: 108, z: 108 },
    });

    const advanceToNextPlayerTurn = () => {
      engine.dispatch({ type: 'end_turn' });
      // Keep AI quiet during this pure lock-level progression test
      const snap = JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot;
      const stateRecord = snap.state as Record<string, unknown>;
      const ozRecord = stateRecord.originZones as Record<string, unknown>;
      const savedAiOz = JSON.parse(JSON.stringify(ozRecord.ai));
      ozRecord.ai = [];
      const quiet = restoreMatch(snap);
      quiet.stepAiTurn();
      const postSnap = JSON.parse(JSON.stringify(quiet.exportSnapshot())) as MatchSnapshot;
      ((postSnap.state as Record<string, unknown>).originZones as Record<string, unknown>).ai =
        savedAiOz;
      engine = restoreMatch(postSnap);
    };

    const howRing = UNIT_PROFILES.howitzer.scootClearanceDistanceMeters;
    const mlrsRing = UNIT_PROFILES.mlrs.scootClearanceDistanceMeters;

    // --- HOWITZER LOCK PROGRESSION (36m -> 23.4m -> 14.4m) ---
    // Turn 1: Shot 1 from (0, -80) -> L1 (36m)
    expect(
      engine.dispatch({
        type: 'fire',
        unitId: 'player-howitzer',
        aim: { azimuthDeg: 270, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    let oz = engine.getFactionView('ai').intel.originZones.find((z) => z.sourceUnitId === 'player-howitzer')!;
    expect(oz.lockLevel).toBe(1);
    expect(oz.radiusMeters).toBeCloseTo(36, 5);
    const oz1Id = oz.id;

    // Sit idle for 2 full turns -> lock MUST NOT reset while idle!
    advanceToNextPlayerTurn();
    advanceToNextPlayerTurn();
    advanceToNextPlayerTurn();

    // Move only 3m short of the Howitzer clearance ring -> still Exposed, next shot escalates to L2 (23.4m)
    const howShortX = howRing - 3;
    const shortMove = engine.dispatch({
      type: 'move',
      unitId: 'player-howitzer',
      destination: { x: howShortX, z: -80 },
    });
    expect(shortMove.ok).toBe(true);
    if (!shortMove.ok) return;
    const howAfterShort = shortMove.view.friendlyUnits.find((u) => u.id === 'player-howitzer')!;
    expect(howAfterShort.lockResetCleared).toBe(false);

    expect(
      engine.dispatch({
        type: 'fire',
        unitId: 'player-howitzer',
        aim: { azimuthDeg: 270, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    oz = engine.getFactionView('ai').intel.originZones.find((z) => z.sourceUnitId === 'player-howitzer')!;
    expect(oz.id).not.toBe(oz1Id); // Replaced previous Origin Zone
    expect(engine.getFactionView('ai').intel.originZones.filter((z) => z.sourceUnitId === 'player-howitzer')).toHaveLength(1);
    expect(oz.lockLevel).toBe(2);
    expect(oz.radiusMeters).toBeCloseTo(36 * 0.65, 5);

    // Next turn: stationary shot -> escalates to L3 (14.4m)
    advanceToNextPlayerTurn();
    expect(
      engine.dispatch({
        type: 'fire',
        unitId: 'player-howitzer',
        aim: { azimuthDeg: 270, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    oz = engine.getFactionView('ai').intel.originZones.find((z) => z.sourceUnitId === 'player-howitzer')!;
    expect(oz.lockLevel).toBe(3);
    expect(oz.radiusMeters).toBeCloseTo(36 * 0.4, 5);
    expect(engine.getFactionView('player').friendlyUnits.find((u) => u.id === 'player-howitzer')!.counterBatteryLockLevel).toBe(3);

    // Next turn: Scoot past the clearance ring (ring + 1 m East) -> lockResetCleared flips true -> firing resets spatially to L1!
    advanceToNextPlayerTurn();
    const clearMove = engine.dispatch({
      type: 'move',
      unitId: 'player-howitzer',
      destination: { x: howShortX + howRing + 1, z: -80 },
    });
    expect(clearMove.ok).toBe(true);
    if (!clearMove.ok) return;
    expect(clearMove.view.friendlyUnits.find((u) => u.id === 'player-howitzer')!.lockResetCleared).toBe(true);

    expect(
      engine.dispatch({
        type: 'fire',
        unitId: 'player-howitzer',
        aim: { azimuthDeg: 270, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    oz = engine.getFactionView('ai').intel.originZones.find((z) => z.sourceUnitId === 'player-howitzer')!;
    expect(oz.lockLevel).toBe(1);
    expect(oz.radiusMeters).toBeCloseTo(36, 5);

    // --- MLRS LOCK PROGRESSION (15m -> 9.75m -> 6m floor) & CLEARANCE-RING SPATIAL RESET ---
    advanceToNextPlayerTurn();
    expect(
      engine.dispatch({
        type: 'fire',
        unitId: 'player-mlrs',
        aim: { azimuthDeg: 90, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    let mlrsOz = engine.getFactionView('ai').intel.originZones.find((z) => z.sourceUnitId === 'player-mlrs')!;
    expect(mlrsOz.lockLevel).toBe(1);
    expect(mlrsOz.radiusMeters).toBeCloseTo(15, 5);

    // Pass 1 turn for MLRS Reload Cooldown, stay put -> Shot 2 escalates to L2 (9.75m)
    advanceToNextPlayerTurn();
    advanceToNextPlayerTurn();
    expect(
      engine.dispatch({
        type: 'fire',
        unitId: 'player-mlrs',
        aim: { azimuthDeg: 90, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    mlrsOz = engine.getFactionView('ai').intel.originZones.find((z) => z.sourceUnitId === 'player-mlrs')!;
    expect(mlrsOz.lockLevel).toBe(2);
    expect(mlrsOz.radiusMeters).toBeCloseTo(15 * 0.65, 5);

    // Pass cooldown turn, move 4m short of the MLRS clearance ring -> still fails reset -> L3 hits 6m minimum floor!
    advanceToNextPlayerTurn();
    advanceToNextPlayerTurn();
    const mlrsShortX = 50 + mlrsRing - 4;
    expect(
      engine.dispatch({
        type: 'move',
        unitId: 'player-mlrs',
        destination: { x: mlrsShortX, z: -70 },
      }).ok,
    ).toBe(true);
    expect(
      engine.dispatch({
        type: 'fire',
        unitId: 'player-mlrs',
        aim: { azimuthDeg: 90, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    mlrsOz = engine.getFactionView('ai').intel.originZones.find((z) => z.sourceUnitId === 'player-mlrs')!;
    expect(mlrsOz.lockLevel).toBe(3);
    expect(mlrsOz.radiusMeters).toBeCloseTo(COUNTER_BATTERY_CONFIG.originZoneMinRadiusMeters, 5);

    // Pass cooldown turn, scoot past the clearance ring West (ring + 1 m) -> resets to L1 (15m)
    advanceToNextPlayerTurn();
    advanceToNextPlayerTurn();
    const mlrsClearMove = engine.dispatch({
      type: 'move',
      unitId: 'player-mlrs',
      destination: { x: mlrsShortX - (mlrsRing + 1), z: -70 },
    });
    expect(mlrsClearMove.ok).toBe(true);
    if (!mlrsClearMove.ok) return;
    expect(mlrsClearMove.view.friendlyUnits.find((u) => u.id === 'player-mlrs')!.lockResetCleared).toBe(true);
    expect(
      engine.dispatch({
        type: 'fire',
        unitId: 'player-mlrs',
        aim: { azimuthDeg: 90, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    mlrsOz = engine.getFactionView('ai').intel.originZones.find((z) => z.sourceUnitId === 'player-mlrs')!;
    expect(mlrsOz.lockLevel).toBe(1);
    expect(mlrsOz.radiusMeters).toBeCloseTo(15, 5);
  });

  it('ages Origin Zones across opposing turns (Fresh 0 -> Aging 1-2 -> Stale 3+ persisting), survives snapshot round-trip, and clears immediately when source Unit is Destroyed', () => {
    const engine = createFlatCounterBatteryMatch({
      playerHowPos: { x: 0, z: -60 },
      aiHowPos: { x: 0, z: 60 },
      aiHowHp: 50, // One direct Howitzer hit destroys ai-howitzer
      withDeploymentZones: true,
    });

    // End Turn 1 so AI fires its Howitzer from (0, 60) -> plots Fresh Origin Zone on player view
    engine.dispatch({ type: 'end_turn' });
    const aiTurn1 = engine.stepAiTurn();
    expect(aiTurn1.view.intel.originZones).toHaveLength(1);
    const aiOz = aiTurn1.view.intel.originZones[0]!;
    expect(aiOz.sourceUnitId).toBe('ai-howitzer');
    expect(aiOz.ageTurns).toBe(0);
    expect(aiOz.freshness).toBe('fresh');

    // Make AI hold fire on subsequent turns by clearing AI intel via snapshot so we can observe clean turn-age decay
    const makeQuietAiSnapshot = (e: ReturnType<typeof createMatch>) => {
      const snap = JSON.parse(JSON.stringify(e.exportSnapshot())) as MatchSnapshot;
      const stateRecord = snap.state as Record<string, unknown>;
      const dz = stateRecord.deploymentZones as Record<string, unknown>;
      const oz = stateRecord.originZones as Record<string, unknown>;
      const ic = stateRecord.impactContacts as Record<string, unknown>;
      dz.ai = null;
      oz.ai = [];
      ic.ai = [];
      stateRecord.wind = { x: 0, z: 0, speed: 0, headingDeg: 0 };
      return restoreMatch(snap);
    };

    let current = makeQuietAiSnapshot(engine);
    // Snapshot round-trip preserves exact Origin Zone state
    expect(current.getFactionView('player').intel.originZones).toEqual(aiTurn1.view.intel.originZones);

    // Turn 2 -> AI Turn 2 (no shot) -> age 1 (aging)
    current.dispatch({ type: 'end_turn' });
    current.stepAiTurn();
    expect(current.getFactionView('player').intel.originZones[0]!.ageTurns).toBe(1);
    expect(current.getFactionView('player').intel.originZones[0]!.freshness).toBe('aging');

    // Turn 3 -> AI Turn 3 (no shot) -> age 2 (aging)
    current.dispatch({ type: 'end_turn' });
    current.stepAiTurn();
    expect(current.getFactionView('player').intel.originZones[0]!.ageTurns).toBe(2);
    expect(current.getFactionView('player').intel.originZones[0]!.freshness).toBe('aging');

    // Turn 4 -> AI Turn 4 (no shot) -> age 3 (stale, persists indefinitely!)
    current.dispatch({ type: 'end_turn' });
    current.stepAiTurn();
    expect(current.getFactionView('player').intel.originZones).toHaveLength(1);
    expect(current.getFactionView('player').intel.originZones[0]!.ageTurns).toBe(3);
    expect(current.getFactionView('player').intel.originZones[0]!.freshness).toBe('stale');

    // Turn 5 -> AI Turn 5 -> age 4 (still persists at stale!)
    current.dispatch({ type: 'end_turn' });
    current.stepAiTurn();
    expect(current.getFactionView('player').intel.originZones).toHaveLength(1);
    expect(current.getFactionView('player').intel.originZones[0]!.ageTurns).toBe(4);
    expect(current.getFactionView('player').intel.originZones[0]!.freshness).toBe('stale');

    // Now destroy ai-howitzer at its current position (Fair AI may have scooted after firing on Turn 1)
    // -> its Origin Zone MUST clear immediately and report clearedOriginZoneId
    current = makeQuietAiSnapshot(current);
    const aiHowCurrent = current
      .getFactionView('ai')
      .friendlyUnits.find((u) => u.id === 'ai-howitzer')!;
    const killAim = solveZeroWindFlatAim('howitzer', 0, -60, aiHowCurrent.position.x, aiHowCurrent.position.z);
    const killRes = current.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: killAim,
    });
    expect(killRes.ok).toBe(true);
    if (!killRes.ok) return;

    const destroyedEvt = killRes.timeline.events.find(
      (e): e is UnitDestroyedEvent => e.type === 'unit_destroyed',
    );
    expect(destroyedEvt).toBeDefined();
    expect(destroyedEvt!.wreck.id).toBe('ai-howitzer');
    expect(destroyedEvt!.clearedOriginZoneId).toBe(aiOz.id);
    expect(killRes.view.intel.originZones).toHaveLength(0);
  });
});
