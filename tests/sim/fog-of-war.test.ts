import { describe, expect, it } from 'vitest';
import {
  BALLISTICS_CONFIG,
  COUNTER_BATTERY_CONFIG,
  HIT_BAND_CONFIG,
  UNIT_PROFILES,
  type ImpactContactPlottedEvent,
  type MaskedProjectileLaunchedEvent,
  type MatchSnapshot,
  type ProjectileImpactedEvent,
  type TurnBeatEvent,
  type UnitDestroyedEvent,
} from '../../src/contracts/sim';
import { createMatch, restoreMatch } from '../../src/sim';

function collectAllObjectKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectAllObjectKeys(item, out);
  } else if (value !== null && typeof value === 'object') {
    for (const [key, val] of Object.entries(value)) {
      out.add(key);
      collectAllObjectKeys(val, out);
    }
  }
  return out;
}

function collectAllNumbers(value: unknown, out: number[] = []): number[] {
  if (typeof value === 'number') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectAllNumbers(item, out);
  } else if (value !== null && typeof value === 'object') {
    for (const val of Object.values(value)) collectAllNumbers(val, out);
  }
  return out;
}

interface UnitOverride {
  readonly id: string;
  readonly side: 'player' | 'ai';
  readonly unitClass: 'howitzer' | 'mlrs';
  readonly x: number;
  readonly z: number;
  readonly hp: number;
}

function createZeroWindFlatMatch(units: readonly UnitOverride[]) {
  const base = createMatch({ seed: 38, flatTerrain: true });
  const snap = base.exportSnapshot();
  const nextSnap: MatchSnapshot = {
    ...snap,
    state: {
      ...snap.state,
      wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
      previousWind: null,
      units: units.map((u) => ({
        id: u.id,
        side: u.side,
        unitClass: u.unitClass,
        x: u.x,
        z: u.z,
        hp: u.hp,
        remainingBudgetMeters: UNIT_PROFILES[u.unitClass].movementBudgetMeters,
        reloadCooldownTurns: 0,
        isPinned: false,
        fireActionSpent: false,
        counterBatteryLockLevel: 1,
        lastFiredPosition: null,
        destroyedOnTurn: u.hp <= 0 ? 1 : null,
      })),
    },
  };
  return restoreMatch(nextSnap);
}

function solveFlatZeroWindAimAt45(
  unitClass: 'howitzer' | 'mlrs',
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
): { azimuthDeg: number; elevationDeg: number; powerPct: number } {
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

describe('ADR-0001 Fog of War & Qualitative Impact Contacts (public src/sim seam, #38)', () => {
  it('anchors qualitative Impact Contacts (direct, heavy >= 50% max Splash, light < 50% max Splash) strictly to the impact coordinate without snapping to the hidden hull', () => {
    const hiddenHull = { x: 0, z: 50 };

    // 1. Direct Hit (impact directly on hidden AI Howitzer at (0, 50), 100 -> 40 HP)
    const directEngine = createZeroWindFlatMatch([
      { id: 'player-howitzer', side: 'player', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'player-mlrs', side: 'player', unitClass: 'mlrs', x: -50, z: -50, hp: 70 },
      { id: 'ai-howitzer', side: 'ai', unitClass: 'howitzer', x: hiddenHull.x, z: hiddenHull.z, hp: 100 },
      { id: 'ai-mlrs', side: 'ai', unitClass: 'mlrs', x: 60, z: 60, hp: 70 },
    ]);
    const directAim = solveFlatZeroWindAimAt45('howitzer', 0, -50, hiddenHull.x, hiddenHull.z);
    const directRes = directEngine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: directAim,
    });
    expect(directRes.ok).toBe(true);
    if (!directRes.ok) return;

    const directPlotted = directRes.timeline.events.find(
      (e): e is ImpactContactPlottedEvent => e.type === 'impact_contact_plotted',
    );
    expect(directPlotted).toBeDefined();
    expect(directPlotted!.intel.hitBand).toBe('direct');
    expect(directPlotted!.intel.ageTurns).toBe(0);
    expect(directPlotted!.intel.freshness).toBe('fresh');
    expect(directRes.view.intel.impactContacts).toHaveLength(1);
    expect(directRes.view.intel.impactContacts[0]!.hitBand).toBe('direct');

    // 2. Heavy Splash (>= 50% of Howitzer splashMaxDamage=40 => >= 20 dmg): impact 6m away from hidden hull
    const heavyTarget = { x: 6, z: 50 };
    const heavyEngine = createZeroWindFlatMatch([
      { id: 'player-howitzer', side: 'player', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'player-mlrs', side: 'player', unitClass: 'mlrs', x: -50, z: -50, hp: 70 },
      { id: 'ai-howitzer', side: 'ai', unitClass: 'howitzer', x: hiddenHull.x, z: hiddenHull.z, hp: 100 },
      { id: 'ai-mlrs', side: 'ai', unitClass: 'mlrs', x: 60, z: 60, hp: 70 },
    ]);
    const heavyRes = heavyEngine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: solveFlatZeroWindAimAt45('howitzer', 0, -50, heavyTarget.x, heavyTarget.z),
    });
    expect(heavyRes.ok).toBe(true);
    if (!heavyRes.ok) return;

    const heavyImpact = heavyRes.timeline.events.find(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    )!;
    const heavyPlotted = heavyRes.timeline.events.find(
      (e): e is ImpactContactPlottedEvent => e.type === 'impact_contact_plotted',
    );
    expect(heavyPlotted).toBeDefined();
    expect(heavyPlotted!.intel.hitBand).toBe('heavy');
    // Strictly anchored to blast impact coordinate (x ~= 6), NEVER snapped to hidden hull (x = 0)
    expect(heavyPlotted!.intel.position).toEqual(heavyImpact.position);
    expect(Math.hypot(heavyPlotted!.intel.position.x - hiddenHull.x, heavyPlotted!.intel.position.z - hiddenHull.z)).toBeGreaterThan(5);
    // Confirm actual damage was >= 50% of splashMaxDamage
    const heavyEnemyHp = heavyEngine.getFactionView('ai').friendlyUnits.find((u) => u.id === 'ai-howitzer')!.hp;
    expect(100 - heavyEnemyHp).toBeGreaterThanOrEqual(
      UNIT_PROFILES.howitzer.splashMaxDamage * HIT_BAND_CONFIG.heavySplashFractionOfMaxSplash,
    );

    // 3. Light Splash (< 50% of splashMaxDamage=40 => < 20 dmg): impact 12m away from hidden hull
    const lightTarget = { x: 12, z: 50 };
    const lightEngine = createZeroWindFlatMatch([
      { id: 'player-howitzer', side: 'player', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'player-mlrs', side: 'player', unitClass: 'mlrs', x: -50, z: -50, hp: 70 },
      { id: 'ai-howitzer', side: 'ai', unitClass: 'howitzer', x: hiddenHull.x, z: hiddenHull.z, hp: 100 },
      { id: 'ai-mlrs', side: 'ai', unitClass: 'mlrs', x: 60, z: 60, hp: 70 },
    ]);
    const lightRes = lightEngine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: solveFlatZeroWindAimAt45('howitzer', 0, -50, lightTarget.x, lightTarget.z),
    });
    expect(lightRes.ok).toBe(true);
    if (!lightRes.ok) return;

    const lightImpact = lightRes.timeline.events.find(
      (e): e is ProjectileImpactedEvent => e.type === 'projectile_impacted',
    )!;
    const lightPlotted = lightRes.timeline.events.find(
      (e): e is ImpactContactPlottedEvent => e.type === 'impact_contact_plotted',
    );
    expect(lightPlotted).toBeDefined();
    expect(lightPlotted!.intel.hitBand).toBe('light');
    expect(lightPlotted!.intel.position).toEqual(lightImpact.position);
    expect(Math.hypot(lightPlotted!.intel.position.x - hiddenHull.x, lightPlotted!.intel.position.z - hiddenHull.z)).toBeGreaterThan(11);
    const lightEnemyHp = lightEngine.getFactionView('ai').friendlyUnits.find((u) => u.id === 'ai-howitzer')!.hp;
    expect(100 - lightEnemyHp).toBeGreaterThan(0);
    expect(100 - lightEnemyHp).toBeLessThan(
      UNIT_PROFILES.howitzer.splashMaxDamage * HIT_BAND_CONFIG.heavySplashFractionOfMaxSplash,
    );
  });

  it('ages Impact Contacts across opposing turns (Fresh 0 -> Aging 1-2) and auto-expires them after 3 opposing turns, surviving snapshot round-trips', () => {
    const engine = createZeroWindFlatMatch([
      { id: 'player-howitzer', side: 'player', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'player-mlrs', side: 'player', unitClass: 'mlrs', x: -50, z: -50, hp: 70 },
      { id: 'ai-howitzer', side: 'ai', unitClass: 'howitzer', x: 0, z: 50, hp: 100 },
      { id: 'ai-mlrs', side: 'ai', unitClass: 'mlrs', x: 60, z: 60, hp: 70 },
    ]);

    // Turn 1: Hit AI Howitzer -> Fresh (age 0)
    const shot = engine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: solveFlatZeroWindAimAt45('howitzer', 0, -50, 6, 50),
    });
    expect(shot.ok).toBe(true);
    expect(engine.getFactionView('player').intel.impactContacts).toHaveLength(1);
    expect(engine.getFactionView('player').intel.impactContacts[0]!.ageTurns).toBe(0);
    expect(engine.getFactionView('player').intel.impactContacts[0]!.freshness).toBe('fresh');

    // Opposing turn 1 ends -> age 1 (aging)
    engine.dispatch({ type: 'end_turn' });
    // Player end_turn must NOT age player's own contacts
    expect(engine.getFactionView('player').intel.impactContacts[0]!.ageTurns).toBe(0);
    engine.stepAiTurn();
    expect(engine.getFactionView('player').intel.impactContacts).toHaveLength(1);
    expect(engine.getFactionView('player').intel.impactContacts[0]!.ageTurns).toBe(1);
    expect(engine.getFactionView('player').intel.impactContacts[0]!.freshness).toBe('aging');

    // Snapshot export/restore preserves exact Impact Contact age & metadata
    const restored = restoreMatch(JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot);
    expect(restored.getFactionView('player').intel.impactContacts).toEqual(
      engine.getFactionView('player').intel.impactContacts,
    );

    // Opposing turn 2 ends -> age 2 (aging)
    restored.dispatch({ type: 'end_turn' });
    restored.stepAiTurn();
    expect(restored.getFactionView('player').intel.impactContacts).toHaveLength(1);
    expect(restored.getFactionView('player').intel.impactContacts[0]!.ageTurns).toBe(2);
    expect(restored.getFactionView('player').intel.impactContacts[0]!.freshness).toBe('aging');

    // Opposing turn 3 ends -> age reaches impactContactExpiryTurns (3) -> auto-expired!
    expect(COUNTER_BATTERY_CONFIG.impactContactExpiryTurns).toBe(3);
    restored.dispatch({ type: 'end_turn' });
    restored.stepAiTurn();
    expect(restored.getFactionView('player').intel.impactContacts).toHaveLength(0);
  });

  it('suppresses spawning an Impact Contact on a lethal hit and clears prior Impact Contacts when revealing a permanent Destroyed wreck', () => {
    const engine = createZeroWindFlatMatch([
      { id: 'player-howitzer', side: 'player', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'player-mlrs', side: 'player', unitClass: 'mlrs', x: -50, z: -50, hp: 70 },
      { id: 'ai-howitzer', side: 'ai', unitClass: 'howitzer', x: 0, z: 50, hp: 80 },
      { id: 'ai-mlrs', side: 'ai', unitClass: 'mlrs', x: 60, z: 60, hp: 70 },
    ]);

    // Turn 1: non-lethal Heavy Splash leaves AI Howitzer alive with an Impact Contact
    const firstShot = engine.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: solveFlatZeroWindAimAt45('howitzer', 0, -50, 6, 50),
    });
    expect(firstShot.ok).toBe(true);
    const firstContactId = engine.getFactionView('player').intel.impactContacts[0]!.id;

    // Advance to Turn 2
    engine.dispatch({ type: 'end_turn' });
    engine.stepAiTurn();

    // Turn 2: lethal Direct Hit reduces AI Howitzer to 0 HP -> wreck revealed, NO new Impact Contact, prior contact cleared!
    // Reset wind via snapshot so zero-wind aim hits cleanly
    const snap = engine.exportSnapshot();
    const zeroWindTurn2 = restoreMatch({
      ...snap,
      state: {
        ...snap.state,
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
      },
    });

    const killShot = zeroWindTurn2.dispatch({
      type: 'fire',
      unitId: 'player-howitzer',
      aim: solveFlatZeroWindAimAt45('howitzer', 0, -50, 0, 50),
    });
    expect(killShot.ok).toBe(true);
    if (!killShot.ok) return;

    // No ImpactContactPlottedEvent emitted on lethal hit
    expect(killShot.timeline.events.some((e) => e.type === 'impact_contact_plotted')).toBe(false);

    // UnitDestroyedEvent reveals wreck and reports cleared Impact Contact IDs
    const destroyedEvt = killShot.timeline.events.find(
      (e): e is UnitDestroyedEvent => e.type === 'unit_destroyed',
    );
    expect(destroyedEvt).toBeDefined();
    expect(destroyedEvt!.wreck.id).toBe('ai-howitzer');
    expect(destroyedEvt!.clearedImpactContactIds).toContain(firstContactId);

    // Player FactionView now shows permanent Destroyed wreck and 0 lingering Impact Contacts
    expect(killShot.view.destroyedWrecks.some((w) => w.id === 'ai-howitzer')).toBe(true);
    expect(killShot.view.intel.impactContacts).toHaveLength(0);
  });

  it('masks incoming opposing fire (Howitzer & 6-rocket MLRS Salvo) to the final terminal descent window after the pre-fire beat, never starting at apex', () => {
    // 1. Procedural battlefield where AI fires Howitzer on Turn 1 using only FactionView('ai')
    const procEngine = createMatch({ seed: 38, archetype: 'central_ridge_passes' });
    procEngine.dispatch({ type: 'end_turn' });
    const aiTurn = procEngine.stepAiTurn();

    const turnBeat = aiTurn.timeline.events.find((e): e is TurnBeatEvent => e.type === 'turn_beat');
    const maskedLaunches = aiTurn.timeline.events.filter(
      (e): e is MaskedProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
    );
    const visibleLaunches = aiTurn.timeline.events.filter(
      (e) => e.type === 'projectile_launched' && e.visibility === 'visible',
    );

    expect(turnBeat).toBeDefined();
    expect(turnBeat!.timeSec).toBe(0);
    expect(turnBeat!.durationSec).toBeGreaterThanOrEqual(0.6);
    expect(turnBeat!.durationSec).toBeLessThanOrEqual(1.0);
    expect(visibleLaunches).toHaveLength(0);
    expect(maskedLaunches.length).toBeGreaterThanOrEqual(1);

    for (const launch of maskedLaunches) {
      const impact = aiTurn.timeline.events.find(
        (e): e is ProjectileImpactedEvent =>
          e.type === 'projectile_impacted' && e.projectileId === launch.projectileId,
      )!;
      expect(impact).toBeDefined();

      // Visible window strictly bounded by terminal descent <= 0.9 s (never apex/ascent!)
      const visibleWindow = launch.impactTimeSec - launch.visibleFromTimeSec;
      expect(launch.visibleFromTimeSec).toBeGreaterThanOrEqual(turnBeat!.durationSec - 1e-9);
      expect(visibleWindow).toBeGreaterThan(0);
      expect(visibleWindow).toBeLessThanOrEqual(BALLISTICS_CONFIG.terminalVisibilityMaxLeadSec + 1e-6);
      // Strictly descending (past apex) at terminal window entry
      expect(launch.entryVelocity.y).toBeLessThan(0);

      // Integrating terminal parabola from (entryPosition, entryVelocity, windAccel) over visibleWindow
      // hits the exact impact coordinate
      const dt = visibleWindow;
      const g = BALLISTICS_CONFIG.gravityMetersPerSecSq;
      const predX = launch.entryPosition.x + launch.entryVelocity.x * dt + 0.5 * launch.windAccel.x * dt * dt;
      const predY = launch.entryPosition.y + launch.entryVelocity.y * dt - 0.5 * g * dt * dt;
      const predZ = launch.entryPosition.z + launch.entryVelocity.z * dt + 0.5 * launch.windAccel.z * dt * dt;
      expect(predX).toBeCloseTo(impact.position.x, 3);
      expect(predY).toBeCloseTo(impact.position.y, 3);
      expect(predZ).toBeCloseTo(impact.position.z, 3);
    }

    // 2. Incoming 6-rocket MLRS Salvo hitting a player unit: all 6 masked, exact friendly numeric HP delta reported,
    // and AI symmetrically records its own Impact Contact without emitting it into player's timeline
    const base = createMatch({ seed: 3801, flatTerrain: true });
    const snap = base.exportSnapshot();
    const mlrsIncomingEngine = restoreMatch({
      ...snap,
      state: {
        ...snap.state,
        activeSide: 'ai',
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
        units: [
          {
            id: 'player-howitzer',
            side: 'player',
            unitClass: 'howitzer',
            x: 0,
            z: -60,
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
            x: -60,
            z: -80,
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
            x: 65,
            z: 85,
            hp: 0,
            remainingBudgetMeters: 0,
            reloadCooldownTurns: 0,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: 1,
          },
          {
            id: 'ai-mlrs',
            side: 'ai',
            unitClass: 'mlrs',
            x: 0,
            z: 70,
            hp: 70,
            remainingBudgetMeters: UNIT_PROFILES.mlrs.movementBudgetMeters,
            reloadCooldownTurns: 0,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: null,
          },
        ],
        // Give AI a fresh Impact Contact right at (0, -60) so AI MLRS fires at player-howitzer
        impactContacts: {
          player: [],
          ai: [
            {
              id: 'ic-ai-seed',
              position: { x: 0, y: 0, z: -60 },
              hitBand: 'direct',
              createdOnTurn: 1,
              ageTurns: 0,
              affectedUnitIds: ['player-howitzer'],
            },
          ],
        },
      },
    });

    const mlrsAiTurn = mlrsIncomingEngine.stepAiTurn();
    const mlrsMasked = mlrsAiTurn.timeline.events.filter(
      (e): e is MaskedProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
    );
    expect(mlrsMasked).toHaveLength(UNIT_PROFILES.mlrs.salvoCount);
    expect(mlrsMasked.every((m) => m.ordnanceType === 'mlrs_rocket')).toBe(true);
    expect(mlrsMasked.every((m) => m.entryVelocity.y < 0)).toBe(true);
    expect(
      mlrsMasked.every(
        (m) => m.impactTimeSec - m.visibleFromTimeSec <= BALLISTICS_CONFIG.terminalVisibilityMaxLeadSec + 1e-6,
      ),
    ).toBe(true);
    // Player timeline NEVER receives AI's private ImpactContactPlottedEvent
    expect(mlrsAiTurn.timeline.events.some((e) => e.type === 'impact_contact_plotted')).toBe(false);

    // Friendly damage taken reports exact numeric HP deltas matching the updated player unit HP
    const impactsWithFriendlyDmg = mlrsAiTurn.timeline.events.filter(
      (e): e is ProjectileImpactedEvent =>
        e.type === 'projectile_impacted' && e.friendlyDamage.length > 0,
    );
    expect(impactsWithFriendlyDmg.length).toBeGreaterThan(0);
    const totalReportedDamage = impactsWithFriendlyDmg.reduce(
      (sum, evt) =>
        sum +
        evt.friendlyDamage
          .filter((r) => r.unitId === 'player-howitzer')
          .reduce((s, r) => s + r.damage, 0),
      0,
    );
    const playerHowitzerAfter = mlrsAiTurn.view.friendlyUnits.find((u) => u.id === 'player-howitzer')!;
    expect(playerHowitzerAfter.hp).toBe(Math.max(0, 100 - totalReportedDamage));
    // Symmetrically, AI's FactionView recorded new Impact Contact(s) if player-howitzer survived
    if (playerHowitzerAfter.hp > 0) {
      expect(mlrsIncomingEngine.getFactionView('ai').intel.impactContacts.length).toBeGreaterThanOrEqual(2);
    }

    // 3. Short-flight incoming shot (~2.0 s flight time): 0.8 * flightTime dominates (impactTime - 0.9),
    // so visible window is strictly <= 0.2 * flightTime (~0.40 s), never 0.9 s and never starting at apex
    const shortSnap = createMatch({ seed: 3802, flatTerrain: true }).exportSnapshot();
    const shortEngine = restoreMatch({
      ...shortSnap,
      state: {
        ...shortSnap.state,
        activeSide: 'ai',
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
        units: [
          {
            id: 'player-howitzer',
            side: 'player',
            unitClass: 'howitzer',
            x: 0,
            z: 0,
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
            x: -60,
            z: -60,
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
            x: 0,
            z: 40,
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
            id: 'ai-mlrs',
            side: 'ai',
            unitClass: 'mlrs',
            x: 60,
            z: 60,
            hp: 0,
            remainingBudgetMeters: 0,
            reloadCooldownTurns: 0,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: 1,
          },
        ],
        impactContacts: {
          player: [],
          ai: [
            {
              id: 'ic-short',
              position: { x: 0, y: 0, z: 0 },
              hitBand: 'direct',
              createdOnTurn: 1,
              ageTurns: 0,
              affectedUnitIds: ['player-howitzer'],
            },
          ],
        },
      },
    });
    const shortRes = shortEngine.stepAiTurn();
    const shortLaunch = shortRes.timeline.events.find(
      (e): e is MaskedProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
    );
    expect(shortLaunch).toBeDefined();
    // 40 m range at 45° => ~2.0 s flight time => 20% terminal window <= 0.45 s (far shorter than 0.9 s)
    expect(shortLaunch!.impactTimeSec - shortLaunch!.visibleFromTimeSec).toBeLessThan(0.5);
    expect(shortLaunch!.entryVelocity.y).toBeLessThan(0);
  });

  it('ADVERSARIAL LEAK CHECK: serialized JSON of FactionView, player ResolutionTimeline, and CraterPatch NEVER leaks hidden opposing coordinates, HP, cooldowns, launch origins, muzzle flashes, or exact enemy damage numbers', () => {
    // Use distinctive sentinel coordinates & stats for living opposing AI units so any leak is immediately caught.
    // After the AI's own turn its Units sit on grid-snapped (integer) Scoot destinations with integer post-damage HP,
    // which can coincide with unrelated integers such as CraterPatch dirtyRect grid indices. The sentinels below are
    // chosen so that, for this deterministic scenario, those derived values stay clear of such false positives.
    const SECRET_HOW_X = 76.1234;
    const SECRET_HOW_Z = 81.5678;
    const SECRET_HOW_HP = 97;
    const SECRET_MLRS_X = -41.2468;
    const SECRET_MLRS_Z = 52.1357;
    const SECRET_MLRS_HP = 67;
    const SECRET_BUDGET = 19.75;

    const base = createMatch({ seed: 999, flatTerrain: true });
    const snap = base.exportSnapshot();
    const engine = restoreMatch({
      ...snap,
      state: {
        ...snap.state,
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
        deploymentZones: {
          player: { id: 'dz-player', center: { x: 0, z: 65 }, radiusMeters: 60, createdOnTurn: 1 },
          ai: { id: 'dz-ai', center: { x: 0, z: -65 }, radiusMeters: 60, createdOnTurn: 1 },
        },
        units: [
          {
            id: 'player-howitzer',
            side: 'player',
            unitClass: 'howitzer',
            x: -20,
            z: -70,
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
            x: 25,
            z: -60,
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
            x: SECRET_HOW_X,
            z: SECRET_HOW_Z,
            hp: SECRET_HOW_HP,
            remainingBudgetMeters: SECRET_BUDGET,
            reloadCooldownTurns: 0,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 2,
            lastFiredPosition: { x: SECRET_HOW_X, z: SECRET_HOW_Z },
            destroyedOnTurn: null,
          },
          {
            id: 'ai-mlrs',
            side: 'ai',
            unitClass: 'mlrs',
            x: SECRET_MLRS_X,
            z: SECRET_MLRS_Z,
            hp: SECRET_MLRS_HP,
            remainingBudgetMeters: SECRET_BUDGET,
            reloadCooldownTurns: 1,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 3,
            lastFiredPosition: { x: SECRET_MLRS_X, z: SECRET_MLRS_Z },
            destroyedOnTurn: null,
          },
        ],
      },
    });

    const assertNoHiddenEnemyLeaks = (
      label: string,
      payload: unknown,
      livingSecrets: ReadonlyArray<{ x: number; z: number; hp: number }>,
    ): void => {
      const json = JSON.stringify(payload);
      const parsed: unknown = JSON.parse(json);
      const numbers = collectAllNumbers(parsed);
      const keys = collectAllObjectKeys(parsed);

      // Forbidden keys that must NEVER exist anywhere in serialized player FactionView or timeline
      expect(keys.has('muzzleFlash'), `${label}: leaked muzzleFlash`).toBe(false);
      expect(keys.has('muzzlePosition'), `${label}: leaked muzzlePosition`).toBe(false);
      expect(keys.has('affectedUnitIds'), `${label}: leaked internal affectedUnitIds`).toBe(false);
      expect(keys.has('enemyDamage'), `${label}: leaked enemyDamage`).toBe(false);

      for (const secret of livingSecrets) {
        expect(
          numbers.some((n) => Math.abs(n - secret.x) < 1e-3),
          `${label}: leaked hidden X coordinate ${secret.x}`,
        ).toBe(false);
        expect(
          numbers.some((n) => Math.abs(n - secret.z) < 1e-3),
          `${label}: leaked hidden Z coordinate ${secret.z}`,
        ).toBe(false);
        expect(
          numbers.includes(secret.hp),
          `${label}: leaked hidden enemy HP ${secret.hp}`,
        ).toBe(false);
      }
      expect(numbers.includes(SECRET_BUDGET), `${label}: leaked hidden enemy budget`).toBe(false);
    };

    const getLivingAiSecrets = () =>
      engine
        .getFactionView('ai')
        .friendlyUnits.filter((u) => !u.destroyed)
        .map((u) => ({ x: u.position.x, z: u.position.z, hp: u.hp }));

    // 1. Initial FactionView('player')
    const initialPlayerView = engine.getFactionView('player');
    assertNoHiddenEnemyLeaks('initial FactionView', initialPlayerView, getLivingAiSecrets());
    for (const opp of initialPlayerView.opposingUnits) {
      expect(Object.keys(opp).sort()).toEqual(['id', 'unitClass', 'visibility']);
      expect(opp.visibility).toBe('hidden');
    }

    // 2. Partial Splash hit (Howitzer hits ~(6m, 5m) away from hidden AI Howitzer -> heavy/light splash)
    const splashAim = solveFlatZeroWindAimAt45(
      'howitzer',
      -20,
      -70,
      SECRET_HOW_X - 6,
      SECRET_HOW_Z - 5,
    );
    const splashRes = engine.dispatch({ type: 'fire', unitId: 'player-howitzer', aim: splashAim });
    expect(splashRes.ok).toBe(true);
    if (!splashRes.ok) return;

    const splashContacts = splashRes.timeline.events.filter(
      (e): e is ImpactContactPlottedEvent => e.type === 'impact_contact_plotted',
    );
    expect(splashContacts).toHaveLength(1);
    expect(Object.keys(splashContacts[0]!.intel).sort()).toEqual([
      'ageTurns',
      'createdOnTurn',
      'freshness',
      'hitBand',
      'id',
      'position',
    ]);
    // Verify ProjectileImpactedEvent.friendlyDamage contains ZERO opposing unit IDs and ZERO enemy damage numbers
    for (const evt of splashRes.timeline.events) {
      if (evt.type === 'projectile_impacted') {
        expect(evt.friendlyDamage.every((r) => r.unitId.startsWith('player-'))).toBe(true);
        if (evt.craterPatch) {
          assertNoHiddenEnemyLeaks('splash CraterPatch', evt.craterPatch, getLivingAiSecrets());
        }
      }
    }
    assertNoHiddenEnemyLeaks('splash timeline', splashRes.timeline, getLivingAiSecrets());
    assertNoHiddenEnemyLeaks('splash post-view', splashRes.view, getLivingAiSecrets());

    // 3. Incoming AI turn (AI Howitzer fires from SECRET_HOW_X, SECRET_HOW_Z)
    engine.dispatch({ type: 'end_turn' });
    const aiTurn1 = engine.stepAiTurn();
    const aiLaunches = aiTurn1.timeline.events.filter(
      (e) => e.type === 'projectile_launched',
    );
    expect(aiLaunches.length).toBeGreaterThan(0);
    for (const launch of aiLaunches) {
      expect(launch.visibility).toBe('masked_incoming');
      const launchKeys = Object.keys(launch);
      expect(launchKeys).not.toContain('origin');
      expect(launchKeys).not.toContain('initialVelocity');
      expect(launchKeys).not.toContain('unitId');
      expect(launchKeys).not.toContain('launchTimeSec');
    }
    assertNoHiddenEnemyLeaks('incoming AI timeline', aiTurn1.timeline, getLivingAiSecrets());
    assertNoHiddenEnemyLeaks('incoming AI post-view', aiTurn1.view, getLivingAiSecrets());

    // 4. Player MLRS 6-rocket Salvo saturating near hidden AI MLRS (partial splashes + misses)
    const salvoAim = solveFlatZeroWindAimAt45(
      'mlrs',
      25,
      -60,
      SECRET_MLRS_X + 5,
      SECRET_MLRS_Z - 4,
    );
    const salvoRes = engine.dispatch({ type: 'fire', unitId: 'player-mlrs', aim: salvoAim });
    expect(salvoRes.ok).toBe(true);
    if (!salvoRes.ok) return;

    assertNoHiddenEnemyLeaks('MLRS salvo timeline', salvoRes.timeline, getLivingAiSecrets());
    assertNoHiddenEnemyLeaks('MLRS salvo post-view', salvoRes.view, getLivingAiSecrets());
    for (const evt of salvoRes.timeline.events) {
      if (evt.type === 'projectile_impacted') {
        expect(evt.friendlyDamage.every((r) => r.unitId.startsWith('player-'))).toBe(true);
        if (evt.craterPatch) {
          assertNoHiddenEnemyLeaks('MLRS CraterPatch', evt.craterPatch, getLivingAiSecrets());
        }
      }
    }

    // 5. Player clean miss on Turn 3 -> zero Impact Contacts added, zero hidden leaks
    engine.dispatch({ type: 'end_turn' });
    const aiTurn2 = engine.stepAiTurn();
    assertNoHiddenEnemyLeaks('incoming AI turn 2', aiTurn2.timeline, getLivingAiSecrets());

    const missAim = solveFlatZeroWindAimAt45('howitzer', -20, -70, -90, 10);
    const missRes = engine.dispatch({ type: 'fire', unitId: 'player-howitzer', aim: missAim });
    expect(missRes.ok).toBe(true);
    if (!missRes.ok) return;
    expect(missRes.timeline.events.some((e) => e.type === 'impact_contact_plotted')).toBe(false);
    assertNoHiddenEnemyLeaks('miss timeline', missRes.timeline, getLivingAiSecrets());
    assertNoHiddenEnemyLeaks('miss post-view', missRes.view, getLivingAiSecrets());
  });

  it('enforces Fair AI non-interference: moving hidden player Units without changing FactionView(ai) produces identical AI decisions', () => {
    const base = createMatch({ seed: 4242, archetype: 'twin_ridges_valley' });
    base.dispatch({ type: 'end_turn' });
    const snapA = base.exportSnapshot();

    // Clone snapshot and relocate hidden player Units by 20m while keeping FactionView('ai') & PRNG bit-identical
    const snapB: MatchSnapshot = JSON.parse(JSON.stringify(snapA)) as MatchSnapshot;
    const rawUnits = snapB.state.units as Array<{ side: string; x: number; z: number }>;
    for (const u of rawUnits) {
      if (u.side === 'player') {
        u.x = Math.max(-100, Math.min(100, u.x + 18));
        u.z = Math.max(-100, Math.min(-20, u.z - 12));
      }
    }

    const engineA = restoreMatch(snapA);
    const engineB = restoreMatch(snapB);
    expect(engineA.getFactionView('ai')).toEqual(engineB.getFactionView('ai'));

    const resA = engineA.stepAiTurn();
    const resB = engineB.stepAiTurn();

    const launchesA = resA.timeline.events.filter(
      (e): e is MaskedProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
    );
    const launchesB = resB.timeline.events.filter(
      (e): e is MaskedProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
    );
    expect(launchesA.length).toBeGreaterThan(0);
    expect(launchesA).toEqual(launchesB);
  });
});
