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
import { createAiCommander, createMatch, restoreMatch } from '../../src/sim';

function createFlatCounterBatteryMatch(options?: {
  northHowPos?: { x: number; z: number };
  northMlrsPos?: { x: number; z: number };
  southHowPos?: { x: number; z: number };
  southMlrsPos?: { x: number; z: number };
  southHowHp?: number;
  southMlrsHp?: number;
  withDeploymentZones?: boolean;
}) {
  const base = createMatch({ seed: 3901, flatTerrain: true });
  const snap = base.exportSnapshot();
  const nHow = options?.northHowPos ?? { x: -26, z: -80 };
  const nMlrs = options?.northMlrsPos ?? { x: 26, z: -68 };
  const sHow = options?.southHowPos ?? { x: 26, z: 80 };
  const sMlrs = options?.southMlrsPos ?? { x: -26, z: 68 };

  const nextSnap: MatchSnapshot = {
    ...snap,
    state: {
      ...snap.state,
      wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
      previousWind: null,
      deploymentZones: options?.withDeploymentZones
        ? {
            north: { id: 'dz-north', center: { x: 0, z: 74 }, radiusMeters: 60, createdOnTurn: 1 },
            south: { id: 'dz-south', center: { x: 0, z: -74 }, radiusMeters: 60, createdOnTurn: 1 },
          }
        : { north: null, south: null },
      units: [
        {
          id: 'north-howitzer',
          side: 'north',
          unitClass: 'howitzer',
          x: nHow.x,
          z: nHow.z,
          hp: UNIT_PROFILES.howitzer.maxHp,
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
          x: nMlrs.x,
          z: nMlrs.z,
          hp: UNIT_PROFILES.mlrs.maxHp,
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
          x: sHow.x,
          z: sHow.z,
          hp: options?.southHowHp ?? UNIT_PROFILES.howitzer.maxHp,
          remainingBudgetMeters: 0,
          needsReload: false,
          isPinned: false,
          fireActionSpent: false,
          counterBatteryLockLevel: 1,
          lastFiredPosition: null,
          destroyedOnTurn: null,
        },
        {
          id: 'south-mlrs',
          side: 'south',
          unitClass: 'mlrs',
          x: sMlrs.x,
          z: sMlrs.z,
          hp: options?.southMlrsHp ?? UNIT_PROFILES.mlrs.maxHp,
          remainingBudgetMeters: 0,
          needsReload: false,
          isPinned: false,
          fireActionSpent: false,
          counterBatteryLockLevel: 1,
          lastFiredPosition: null,
          destroyedOnTurn: null,
        },
        // Out of the way, with their radars listening: zones come at their passive size.
        {
          id: 'north-radar',
          side: 'north',
          unitClass: 'radar',
          x: 70,
          z: -112,
          hp: UNIT_PROFILES.radar.maxHp,
          remainingBudgetMeters: 0,
          needsReload: false,
          isPinned: false,
          fireActionSpent: false,
          counterBatteryLockLevel: 1,
          lastFiredPosition: null,
          destroyedOnTurn: null,
        },
        {
          id: 'south-radar',
          side: 'south',
          unitClass: 'radar',
          x: -70,
          z: 112,
          hp: UNIT_PROFILES.radar.maxHp,
          remainingBudgetMeters: 0,
          needsReload: false,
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
    // Place North Howitzer near NW corner (-108, -108) to exercise playable-bound clamping too
    const engine = createFlatCounterBatteryMatch({
      northHowPos: { x: -108, z: -108 },
      withDeploymentZones: true,
    });

    expect(engine.getFactionView('south').intel.deploymentZone).not.toBeNull();
    expect(engine.getFactionView('south').intel.originZones).toHaveLength(0);

    // Fire deliberately OUT OF BOUNDS (North-West at 100% power)
    const oobShot = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 315, elevationDeg: 45, powerPct: 100 },
    });
    expect(oobShot.ok).toBe(true);
    if (!oobShot.ok) return;

    // ADR-0002: Active shooter NEVER sees opponent's offset Origin Zone in their own FactionView or timeline
    expect(oobShot.view.intel.originZones).toHaveLength(0);
    expect(oobShot.timeline.events.some((e) => e.type === 'origin_zone_plotted')).toBe(false);
    expect(oobShot.timeline.events.some((e) => e.type === 'deployment_zone_cleared')).toBe(false);

    // Shooter sees ONLY their own true firing coordinate and scoot-clearance radius
    const shooterView = oobShot.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    expect(shooterView.lastFiredPosition).toEqual({ x: -108, z: -108 });
    expect(shooterView.scootClearanceRadiusMeters).toBe(
      UNIT_PROFILES.howitzer.scootClearanceDistanceMeters,
    );
    expect(shooterView.lockResetCleared).toBe(false);
    expect(shooterView.counterBatteryLockLevel).toBe(1);

    // Opposing FactionView('south') receives playable-clamped Origin Zone strictly containing (-108, -108)
    // and immediately clears Turn 1 Deployment Zone!
    const southView1 = engine.getFactionView('south');
    expect(southView1.intel.deploymentZone).toBeNull();
    expect(southView1.intel.originZones).toHaveLength(1);
    const oz1 = southView1.intel.originZones[0]!;
    expect(oz1.sourceUnitId).toBe('north-howitzer');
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

    // Run South AI turn on procedural map -> North receives OriginZonePlotted + DeploymentZoneCleared on incoming timeline
    const procEngine = createMatch({ seed: 39, archetype: 'central_ridge_passes' });
    const southAi = createAiCommander({ side: 'south', seed: 39 });
    expect(procEngine.getFactionView('north').intel.deploymentZone).not.toBeNull();
    procEngine.dispatch('north', { type: 'end_turn' });
    southAi.playTurn(procEngine);

    const incoming = procEngine.getIncomingTimeline('north')!;
    expect(incoming).not.toBeNull();
    const ozEvent = incoming.events.find(
      (e): e is OriginZonePlottedEvent => e.type === 'origin_zone_plotted',
    );
    const dzClearedEvent = incoming.events.find(
      (e): e is DeploymentZoneClearedEvent => e.type === 'deployment_zone_cleared',
    );
    expect(ozEvent).toBeDefined();
    expect(dzClearedEvent).toBeDefined();
    const northPostView = procEngine.getFactionView('north');
    expect(northPostView.intel.deploymentZone).toBeNull();
    // Both guns may have fired, so look the plotted zone up by its Unit.
    const plotted = northPostView.intel.originZones.find((z) => z.id === ozEvent!.intel.id)!;
    expect(plotted).toBeDefined();
    expect(plotted.ageTurns).toBe(0);
    expect(plotted.freshness).toBe('fresh');

    // Verify South's true launch coordinate is strictly inside the plotted Origin Zone
    const southUnit = procEngine
      .getFactionView('south')
      .friendlyUnits.find((u) => u.id === ozEvent!.intel.sourceUnitId)!;
    const dist = Math.hypot(
      ozEvent!.intel.center.x - southUnit.lastFiredPosition!.x,
      ozEvent!.intel.center.z - southUnit.lastFiredPosition!.z,
    );
    expect(dist).toBeLessThan(ozEvent!.intel.radiusMeters);
  });

  it('tightens 3-level Counter-Battery Lock (100% -> 65% -> 40% with 6m floor) for Howitzer and MLRS, never resets while idle, and resets spatially only at >= 50% Movement Budget', () => {
    const engine = createFlatCounterBatteryMatch({
      northHowPos: { x: 0, z: -80 },
      northMlrsPos: { x: 50, z: -70 },
      southHowPos: { x: -108, z: 108 },
      southMlrsPos: { x: 108, z: 108 },
    });

    const advanceToNextNorthTurn = () => {
      expect(engine.dispatch('north', { type: 'end_turn' }).ok).toBe(true);
      expect(engine.dispatch('south', { type: 'end_turn' }).ok).toBe(true);
    };

    const howRing = UNIT_PROFILES.howitzer.scootClearanceDistanceMeters;
    const mlrsRing = UNIT_PROFILES.mlrs.scootClearanceDistanceMeters;

    // --- HOWITZER LOCK PROGRESSION (36m -> 23.4m -> 14.4m) ---
    expect(
      engine.dispatch('north', {
        type: 'fire',
        unitId: 'north-howitzer',
        aim: { azimuthDeg: 270, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    let oz = engine.getFactionView('south').intel.originZones.find((z) => z.sourceUnitId === 'north-howitzer')!;
    expect(oz.lockLevel).toBe(1);
    expect(oz.radiusMeters).toBeCloseTo(36, 5);
    const oz1Id = oz.id;

    // Sit idle for 2 full turns -> lock MUST NOT reset while idle!
    advanceToNextNorthTurn();
    advanceToNextNorthTurn();
    advanceToNextNorthTurn();

    // Move only 3m short of the Howitzer clearance ring -> still Exposed, next shot escalates to L2 (23.4m)
    const howShortX = howRing - 3;
    const shortMove = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: { x: howShortX, z: -80 },
    });
    expect(shortMove.ok).toBe(true);
    if (!shortMove.ok) return;
    const howAfterShort = shortMove.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    expect(howAfterShort.lockResetCleared).toBe(false);

    expect(
      engine.dispatch('north', {
        type: 'fire',
        unitId: 'north-howitzer',
        aim: { azimuthDeg: 270, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    oz = engine.getFactionView('south').intel.originZones.find((z) => z.sourceUnitId === 'north-howitzer')!;
    expect(oz.id).not.toBe(oz1Id);
    expect(engine.getFactionView('south').intel.originZones.filter((z) => z.sourceUnitId === 'north-howitzer')).toHaveLength(1);
    expect(oz.lockLevel).toBe(2);
    expect(oz.radiusMeters).toBeCloseTo(36 * 0.65, 5);

    // Next turn: stationary shot -> escalates to L3 (14.4m)
    advanceToNextNorthTurn();
    expect(
      engine.dispatch('north', {
        type: 'fire',
        unitId: 'north-howitzer',
        aim: { azimuthDeg: 270, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    oz = engine.getFactionView('south').intel.originZones.find((z) => z.sourceUnitId === 'north-howitzer')!;
    expect(oz.lockLevel).toBe(3);
    expect(oz.radiusMeters).toBeCloseTo(36 * 0.4, 5);
    expect(engine.getFactionView('north').friendlyUnits.find((u) => u.id === 'north-howitzer')!.counterBatteryLockLevel).toBe(3);

    // Next turn: Scoot past the clearance ring (ring + 1 m East) -> lockResetCleared flips true -> firing resets spatially to L1!
    advanceToNextNorthTurn();
    const clearMove = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: { x: howShortX + howRing + 1, z: -80 },
    });
    expect(clearMove.ok).toBe(true);
    if (!clearMove.ok) return;
    expect(clearMove.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!.lockResetCleared).toBe(true);

    expect(
      engine.dispatch('north', {
        type: 'fire',
        unitId: 'north-howitzer',
        aim: { azimuthDeg: 270, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    oz = engine.getFactionView('south').intel.originZones.find((z) => z.sourceUnitId === 'north-howitzer')!;
    expect(oz.lockLevel).toBe(1);
    expect(oz.radiusMeters).toBeCloseTo(36, 5);

    // --- MLRS LOCK PROGRESSION (15m -> 9.75m -> 6m floor) & CLEARANCE-RING SPATIAL RESET ---
    advanceToNextNorthTurn();
    expect(
      engine.dispatch('north', {
        type: 'fire',
        unitId: 'north-mlrs',
        aim: { azimuthDeg: 90, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    let mlrsOz = engine.getFactionView('south').intel.originZones.find((z) => z.sourceUnitId === 'north-mlrs')!;
    expect(mlrsOz.lockLevel).toBe(1);
    expect(mlrsOz.radiusMeters).toBeCloseTo(15, 5);

    // Reload, stay put -> Shot 2 escalates to L2 (9.75m)
    advanceToNextNorthTurn();
    expect(engine.dispatch('north', { type: 'reload', unitId: 'north-mlrs' }).ok).toBe(true);
    advanceToNextNorthTurn();
    expect(
      engine.dispatch('north', {
        type: 'fire',
        unitId: 'north-mlrs',
        aim: { azimuthDeg: 90, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    mlrsOz = engine.getFactionView('south').intel.originZones.find((z) => z.sourceUnitId === 'north-mlrs')!;
    expect(mlrsOz.lockLevel).toBe(2);
    expect(mlrsOz.radiusMeters).toBeCloseTo(15 * 0.65, 5);

    // Reload, then move 4m short of the MLRS clearance ring -> still fails reset -> L3 hits 6m minimum floor!
    advanceToNextNorthTurn();
    expect(engine.dispatch('north', { type: 'reload', unitId: 'north-mlrs' }).ok).toBe(true);
    advanceToNextNorthTurn();
    const mlrsShortX = 50 + mlrsRing - 4;
    expect(
      engine.dispatch('north', {
        type: 'move',
        unitId: 'north-mlrs',
        destination: { x: mlrsShortX, z: -70 },
      }).ok,
    ).toBe(true);
    expect(
      engine.dispatch('north', {
        type: 'fire',
        unitId: 'north-mlrs',
        aim: { azimuthDeg: 90, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    mlrsOz = engine.getFactionView('south').intel.originZones.find((z) => z.sourceUnitId === 'north-mlrs')!;
    expect(mlrsOz.lockLevel).toBe(3);
    expect(mlrsOz.radiusMeters).toBeCloseTo(COUNTER_BATTERY_CONFIG.originZoneMinRadiusMeters, 5);

    // Reload, then scoot past the clearance ring West (ring + 1 m) -> resets to L1 (15m)
    advanceToNextNorthTurn();
    expect(engine.dispatch('north', { type: 'reload', unitId: 'north-mlrs' }).ok).toBe(true);
    advanceToNextNorthTurn();
    const mlrsClearMove = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-mlrs',
      destination: { x: mlrsShortX - (mlrsRing + 1), z: -70 },
    });
    expect(mlrsClearMove.ok).toBe(true);
    if (!mlrsClearMove.ok) return;
    expect(mlrsClearMove.view.friendlyUnits.find((u) => u.id === 'north-mlrs')!.lockResetCleared).toBe(true);
    expect(
      engine.dispatch('north', {
        type: 'fire',
        unitId: 'north-mlrs',
        aim: { azimuthDeg: 90, elevationDeg: 45, powerPct: 100 },
      }).ok,
    ).toBe(true);
    mlrsOz = engine.getFactionView('south').intel.originZones.find((z) => z.sourceUnitId === 'north-mlrs')!;
    expect(mlrsOz.lockLevel).toBe(1);
    expect(mlrsOz.radiusMeters).toBeCloseTo(15, 5);
  });

  it('ages Origin Zones across opposing turns (Fresh 0 -> Aging 1-2 -> Stale 3+ persisting), survives snapshot round-trip, and clears immediately when source Unit is Destroyed', () => {
    const engine = createFlatCounterBatteryMatch({
      northHowPos: { x: 0, z: -60 },
      southHowPos: { x: 0, z: 60 },
      southHowHp: 50, // One direct Howitzer hit destroys south-howitzer
      withDeploymentZones: true,
    });

    // End Turn 1 so South fires its Howitzer from (0, 60) -> plots Fresh Origin Zone on North view
    engine.dispatch('north', { type: 'end_turn' });
    const southFire = engine.dispatch('south', {
      type: 'fire',
      unitId: 'south-howitzer',
      aim: { azimuthDeg: 0, elevationDeg: 45, powerPct: 50 },
    });
    expect(southFire.ok).toBe(true);
    engine.dispatch('south', { type: 'end_turn' });

    const northTurn2View = engine.getFactionView('north');
    expect(northTurn2View.intel.originZones).toHaveLength(1);
    const southOz = northTurn2View.intel.originZones[0]!;
    expect(southOz.sourceUnitId).toBe('south-howitzer');
    expect(southOz.ageTurns).toBe(0);
    expect(southOz.freshness).toBe('fresh');

    // Snapshot round-trip preserves exact Origin Zone state
    const current = restoreMatch(JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot);
    expect(current.getFactionView('north').intel.originZones).toEqual(northTurn2View.intel.originZones);

    // Turn 2 -> South Turn 2 (no shot) -> age 1 (aging)
    current.dispatch('north', { type: 'end_turn' });
    current.dispatch('south', { type: 'end_turn' });
    expect(current.getFactionView('north').intel.originZones[0]!.ageTurns).toBe(1);
    expect(current.getFactionView('north').intel.originZones[0]!.freshness).toBe('aging');

    // Turn 3 -> South Turn 3 (no shot) -> age 2 (aging)
    current.dispatch('north', { type: 'end_turn' });
    current.dispatch('south', { type: 'end_turn' });
    expect(current.getFactionView('north').intel.originZones[0]!.ageTurns).toBe(2);
    expect(current.getFactionView('north').intel.originZones[0]!.freshness).toBe('aging');

    // Turn 4 -> South Turn 4 (no shot) -> age 3 (stale, persists indefinitely!)
    current.dispatch('north', { type: 'end_turn' });
    current.dispatch('south', { type: 'end_turn' });
    expect(current.getFactionView('north').intel.originZones).toHaveLength(1);
    expect(current.getFactionView('north').intel.originZones[0]!.ageTurns).toBe(3);
    expect(current.getFactionView('north').intel.originZones[0]!.freshness).toBe('stale');

    // Turn 5 -> South Turn 5 -> age 4 (still persists at stale!)
    current.dispatch('north', { type: 'end_turn' });
    current.dispatch('south', { type: 'end_turn' });
    expect(current.getFactionView('north').intel.originZones).toHaveLength(1);
    expect(current.getFactionView('north').intel.originZones[0]!.ageTurns).toBe(4);
    expect(current.getFactionView('north').intel.originZones[0]!.freshness).toBe('stale');

    // Zero wind via snapshot so zero-wind kill aim lands cleanly on south-howitzer
    const snap = JSON.parse(JSON.stringify(current.exportSnapshot())) as MatchSnapshot;
    (snap.state as Record<string, unknown>).wind = { x: 0, z: 0, speed: 0, headingDeg: 0 };
    const zeroWindEngine = restoreMatch(snap);

    const southHowCurrent = zeroWindEngine
      .getFactionView('south')
      .friendlyUnits.find((u) => u.id === 'south-howitzer')!;
    const killAim = solveZeroWindFlatAim('howitzer', 0, -60, southHowCurrent.position.x, southHowCurrent.position.z);
    const killRes = zeroWindEngine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: killAim,
    });
    expect(killRes.ok).toBe(true);
    if (!killRes.ok) return;

    const destroyedEvt = killRes.timeline.events.find(
      (e): e is UnitDestroyedEvent => e.type === 'unit_destroyed',
    );
    expect(destroyedEvt).toBeDefined();
    expect(destroyedEvt!.wreck.id).toBe('south-howitzer');
    expect(destroyedEvt!.clearedOriginZoneId).toBe(southOz.id);
    expect(killRes.view.intel.originZones).toHaveLength(0);
  });
});
