import { describe, expect, it } from 'vitest';
import {
  BALLISTICS_CONFIG,
  COUNTER_BATTERY_CONFIG,
  HIT_BAND_CONFIG,
  UNIT_PROFILES,
  type FactionSide,
  type ImpactContactPlottedEvent,
  type MaskedProjectileLaunchedEvent,
  type MatchSnapshot,
  type ProjectileImpactedEvent,
  type TurnBeatEvent,
  type UnitDestroyedEvent,
} from '../../src/contracts/sim';
import { computeScootField, createAiCommander, createMatch, restoreMatch, sampleScootPath } from '../../src/sim';
import { ONE_EXACT_SHELL, useRules } from '../support/rules';

useRules(ONE_EXACT_SHELL);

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
  readonly side: FactionSide;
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
        remainingBudgetMeters: 0,
        needsReload: false,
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

    // 1. Direct Hit (impact directly on hidden South Howitzer at (0, 50), 100 -> 40 HP)
    const directEngine = createZeroWindFlatMatch([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: -50, z: -50, hp: 70 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: hiddenHull.x, z: hiddenHull.z, hp: 100 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: 60, z: 60, hp: 70 },
    ]);
    const directAim = solveFlatZeroWindAimAt45('howitzer', 0, -50, hiddenHull.x, hiddenHull.z);
    const directRes = directEngine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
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

    // 2. Heavy Splash (>= 50% of Howitzer splashMaxDamage): impact 6m away from hidden hull
    const heavyTarget = { x: 6, z: 50 };
    const heavyEngine = createZeroWindFlatMatch([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: -50, z: -50, hp: 70 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: hiddenHull.x, z: hiddenHull.z, hp: 100 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: 60, z: 60, hp: 70 },
    ]);
    const heavyRes = heavyEngine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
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
    expect(heavyPlotted!.intel.position).toEqual(heavyImpact.position);
    expect(Math.hypot(heavyPlotted!.intel.position.x - hiddenHull.x, heavyPlotted!.intel.position.z - hiddenHull.z)).toBeGreaterThan(5);
    const heavyEnemyHp = heavyEngine.getFactionView('south').friendlyUnits.find((u) => u.id === 'south-howitzer')!.hp;
    expect(100 - heavyEnemyHp).toBeGreaterThanOrEqual(
      UNIT_PROFILES.howitzer.splashMaxDamage * HIT_BAND_CONFIG.heavySplashFractionOfMaxSplash,
    );

    // 3. Light Splash (< 50% of splashMaxDamage): impact 12m away from hidden hull
    const lightTarget = { x: 12, z: 50 };
    const lightEngine = createZeroWindFlatMatch([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: -50, z: -50, hp: 70 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: hiddenHull.x, z: hiddenHull.z, hp: 100 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: 60, z: 60, hp: 70 },
    ]);
    const lightRes = lightEngine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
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
    const lightEnemyHp = lightEngine.getFactionView('south').friendlyUnits.find((u) => u.id === 'south-howitzer')!.hp;
    expect(100 - lightEnemyHp).toBeGreaterThan(0);
    expect(100 - lightEnemyHp).toBeLessThan(
      UNIT_PROFILES.howitzer.splashMaxDamage * HIT_BAND_CONFIG.heavySplashFractionOfMaxSplash,
    );
  });

  it('ages Impact Contacts across opposing turns (Fresh 0 -> Aging 1-2) and auto-expires them after 3 opposing turns, surviving snapshot round-trips', () => {
    const engine = createZeroWindFlatMatch([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: -50, z: -50, hp: 70 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 0, z: 50, hp: 100 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: 60, z: 60, hp: 70 },
    ]);

    // Turn 1: Hit South Howitzer -> Fresh (age 0)
    const shot = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: solveFlatZeroWindAimAt45('howitzer', 0, -50, 6, 50),
    });
    expect(shot.ok).toBe(true);
    expect(engine.getFactionView('north').intel.impactContacts).toHaveLength(1);
    expect(engine.getFactionView('north').intel.impactContacts[0]!.ageTurns).toBe(0);
    expect(engine.getFactionView('north').intel.impactContacts[0]!.freshness).toBe('fresh');

    // Opposing turn 1 ends -> age 1 (aging)
    engine.dispatch('north', { type: 'end_turn' });
    // North end_turn must NOT age North's own contacts
    expect(engine.getFactionView('north').intel.impactContacts[0]!.ageTurns).toBe(0);
    engine.dispatch('south', { type: 'end_turn' });
    expect(engine.getFactionView('north').intel.impactContacts).toHaveLength(1);
    expect(engine.getFactionView('north').intel.impactContacts[0]!.ageTurns).toBe(1);
    expect(engine.getFactionView('north').intel.impactContacts[0]!.freshness).toBe('aging');

    // Snapshot export/restore preserves exact Impact Contact age & metadata
    const restored = restoreMatch(JSON.parse(JSON.stringify(engine.exportSnapshot())) as MatchSnapshot);
    expect(restored.getFactionView('north').intel.impactContacts).toEqual(
      engine.getFactionView('north').intel.impactContacts,
    );

    // Opposing turn 2 ends -> age 2 (aging)
    restored.dispatch('north', { type: 'end_turn' });
    restored.dispatch('south', { type: 'end_turn' });
    expect(restored.getFactionView('north').intel.impactContacts).toHaveLength(1);
    expect(restored.getFactionView('north').intel.impactContacts[0]!.ageTurns).toBe(2);
    expect(restored.getFactionView('north').intel.impactContacts[0]!.freshness).toBe('aging');

    // Opposing turn 3 ends -> age reaches impactContactExpiryTurns (3) -> auto-expired!
    expect(COUNTER_BATTERY_CONFIG.impactContactExpiryTurns).toBe(3);
    restored.dispatch('north', { type: 'end_turn' });
    restored.dispatch('south', { type: 'end_turn' });
    expect(restored.getFactionView('north').intel.impactContacts).toHaveLength(0);
  });

  it('suppresses spawning an Impact Contact on a lethal hit and clears prior Impact Contacts when revealing a permanent Destroyed wreck', () => {
    const engine = createZeroWindFlatMatch([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 0, z: -50, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: -50, z: -50, hp: 70 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 0, z: 50, hp: 80 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: 60, z: 60, hp: 70 },
    ]);

    // Turn 1: non-lethal Heavy Splash leaves South Howitzer alive with an Impact Contact
    const firstShot = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: solveFlatZeroWindAimAt45('howitzer', 0, -50, 6, 50),
    });
    expect(firstShot.ok).toBe(true);
    const firstContactId = engine.getFactionView('north').intel.impactContacts[0]!.id;

    // Advance to Turn 2
    engine.dispatch('north', { type: 'end_turn' });
    engine.dispatch('south', { type: 'end_turn' });

    // Turn 2: lethal Direct Hit reduces South Howitzer to 0 HP -> wreck revealed, NO new Impact Contact, prior contact cleared!
    const snap = engine.exportSnapshot();
    const zeroWindTurn2 = restoreMatch({
      ...snap,
      state: {
        ...snap.state,
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
      },
    });

    const killShot = zeroWindTurn2.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: solveFlatZeroWindAimAt45('howitzer', 0, -50, 0, 50),
    });
    expect(killShot.ok).toBe(true);
    if (!killShot.ok) return;

    expect(killShot.timeline.events.some((e) => e.type === 'impact_contact_plotted')).toBe(false);

    const destroyedEvt = killShot.timeline.events.find(
      (e): e is UnitDestroyedEvent => e.type === 'unit_destroyed',
    );
    expect(destroyedEvt).toBeDefined();
    expect(destroyedEvt!.wreck.id).toBe('south-howitzer');
    expect(destroyedEvt!.clearedImpactContactIds).toContain(firstContactId);

    expect(killShot.view.destroyedWrecks.some((w) => w.id === 'south-howitzer')).toBe(true);
    expect(killShot.view.intel.impactContacts).toHaveLength(0);
  });

  it('masks incoming opposing fire (Howitzer & 6-rocket MLRS Salvo) to the final terminal descent window after the pre-fire beat, never starting at apex', () => {
    // 1. Procedural battlefield where South AI fires Howitzer on Turn 1 using only FactionView('south')
    const procEngine = createMatch({ seed: 38, archetype: 'central_ridge_passes' });
    const southAi = createAiCommander({ side: 'south', seed: 38 });
    procEngine.dispatch('north', { type: 'end_turn' });
    southAi.playTurn(procEngine);
    const incoming1 = procEngine.getIncomingTimeline('north')!;
    expect(incoming1).not.toBeNull();

    const turnBeat = incoming1.events.find((e): e is TurnBeatEvent => e.type === 'turn_beat');
    const maskedLaunches = incoming1.events.filter(
      (e): e is MaskedProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
    );
    const visibleLaunches = incoming1.events.filter(
      (e) => e.type === 'projectile_launched' && e.visibility === 'visible',
    );

    expect(turnBeat).toBeDefined();
    expect(turnBeat!.timeSec).toBe(0);
    expect(turnBeat!.durationSec).toBeGreaterThanOrEqual(0.6);
    expect(turnBeat!.durationSec).toBeLessThanOrEqual(1.0);
    expect(visibleLaunches).toHaveLength(0);
    expect(maskedLaunches.length).toBeGreaterThanOrEqual(1);

    for (const launch of maskedLaunches) {
      const impact = incoming1.events.find(
        (e): e is ProjectileImpactedEvent =>
          e.type === 'projectile_impacted' && e.projectileId === launch.projectileId,
      )!;
      expect(impact).toBeDefined();

      const visibleWindow = launch.impactTimeSec - launch.visibleFromTimeSec;
      expect(launch.visibleFromTimeSec).toBeGreaterThanOrEqual(turnBeat!.durationSec - 1e-9);
      expect(visibleWindow).toBeGreaterThan(0);
      expect(visibleWindow).toBeLessThanOrEqual(BALLISTICS_CONFIG.terminalVisibilityMaxLeadSec + 1e-6);
      expect(launch.entryVelocity.y).toBeLessThan(0);

      const dt = visibleWindow;
      const g = BALLISTICS_CONFIG.gravityMetersPerSecSq;
      const predX = launch.entryPosition.x + launch.entryVelocity.x * dt + 0.5 * launch.windAccel.x * dt * dt;
      const predY = launch.entryPosition.y + launch.entryVelocity.y * dt - 0.5 * g * dt * dt;
      const predZ = launch.entryPosition.z + launch.entryVelocity.z * dt + 0.5 * launch.windAccel.z * dt * dt;
      expect(predX).toBeCloseTo(impact.position.x, 3);
      expect(predY).toBeCloseTo(impact.position.y, 3);
      expect(predZ).toBeCloseTo(impact.position.z, 3);
    }

    // 2. Incoming 6-rocket MLRS Salvo hitting a North unit: all 6 masked, exact friendly numeric HP delta reported,
    // and South symmetrically records its own Impact Contact without emitting it into North's incoming timeline
    const base = createMatch({ seed: 3801, flatTerrain: true });
    const snap = base.exportSnapshot();
    const mlrsIncomingEngine = restoreMatch({
      ...snap,
      state: {
        ...snap.state,
        activeSide: 'south',
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
        units: [
          {
            id: 'north-howitzer',
            side: 'north',
            unitClass: 'howitzer',
            x: 0,
            z: -60,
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
            x: -60,
            z: -80,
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
            x: 65,
            z: 85,
            hp: 0,
            remainingBudgetMeters: 0,
            needsReload: false,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: 1,
          },
          {
            id: 'south-mlrs',
            side: 'south',
            unitClass: 'mlrs',
            x: 0,
            z: 70,
            hp: 70,
            remainingBudgetMeters: 0,
            needsReload: false,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: null,
          },
        ],
        impactContacts: {
          north: [],
          south: [
            {
              id: 'ic-south-seed',
              position: { x: 0, y: 0, z: -60 },
              hitBand: 'direct',
              createdOnTurn: 1,
              ageTurns: 0,
              affectedUnitIds: ['north-howitzer'],
            },
          ],
        },
      },
    });

    const mlrsAi = createAiCommander({ side: 'south', seed: 3801 });
    mlrsAi.playTurn(mlrsIncomingEngine);
    const mlrsIncoming = mlrsIncomingEngine.getIncomingTimeline('north')!;
    expect(mlrsIncoming).not.toBeNull();
    const mlrsMasked = mlrsIncoming.events.filter(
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
    expect(mlrsIncoming.events.some((e) => e.type === 'impact_contact_plotted')).toBe(false);

    const impactsWithFriendlyDmg = mlrsIncoming.events.filter(
      (e): e is ProjectileImpactedEvent =>
        e.type === 'projectile_impacted' && e.friendlyDamage.length > 0,
    );
    expect(impactsWithFriendlyDmg.length).toBeGreaterThan(0);
    const totalReportedDamage = impactsWithFriendlyDmg.reduce(
      (sum, evt) =>
        sum +
        evt.friendlyDamage
          .filter((r) => r.unitId === 'north-howitzer')
          .reduce((s, r) => s + r.damage, 0),
      0,
    );
    const northHowitzerAfter = mlrsIncomingEngine
      .getFactionView('north')
      .friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    expect(northHowitzerAfter.hp).toBe(Math.max(0, 100 - totalReportedDamage));
    if (northHowitzerAfter.hp > 0) {
      expect(mlrsIncomingEngine.getFactionView('south').intel.impactContacts.length).toBeGreaterThanOrEqual(2);
    }

    // 3. Short-flight incoming shot (~2.0 s flight time): 0.8 * flightTime dominates (impactTime - 0.9)
    const shortSnap = createMatch({ seed: 3802, flatTerrain: true }).exportSnapshot();
    const shortEngine = restoreMatch({
      ...shortSnap,
      state: {
        ...shortSnap.state,
        activeSide: 'south',
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
        units: [
          {
            id: 'north-howitzer',
            side: 'north',
            unitClass: 'howitzer',
            x: 0,
            z: 0,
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
            x: -60,
            z: -60,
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
            x: 0,
            z: 40,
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
            id: 'south-mlrs',
            side: 'south',
            unitClass: 'mlrs',
            x: 60,
            z: 60,
            hp: 0,
            remainingBudgetMeters: 0,
            needsReload: false,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 1,
            lastFiredPosition: null,
            destroyedOnTurn: 1,
          },
        ],
        impactContacts: {
          north: [],
          south: [
            {
              id: 'ic-short',
              position: { x: 0, y: 0, z: 0 },
              hitBand: 'direct',
              createdOnTurn: 1,
              ageTurns: 0,
              affectedUnitIds: ['north-howitzer'],
            },
          ],
        },
      },
    });
    const shortAi = createAiCommander({ side: 'south', seed: 3802 });
    shortAi.playTurn(shortEngine);
    const shortIncoming = shortEngine.getIncomingTimeline('north')!;
    const shortLaunch = shortIncoming.events.find(
      (e): e is MaskedProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
    );
    expect(shortLaunch).toBeDefined();
    expect(shortLaunch!.impactTimeSec - shortLaunch!.visibleFromTimeSec).toBeLessThan(0.5);
    expect(shortLaunch!.entryVelocity.y).toBeLessThan(0);
  });

  it('ADVERSARIAL LEAK CHECK: serialized JSON of FactionView, North ResolutionTimeline, and CraterPatch NEVER leaks hidden opposing coordinates, HP, cooldowns, launch origins, muzzle flashes, or exact enemy damage numbers', () => {
    const SECRET_HOW_X = 76.1234;
    const SECRET_HOW_Z = 81.5678;
    const SECRET_HOW_HP = 97;
    const SECRET_MLRS_X = -41.2468;
    const SECRET_MLRS_Z = 52.1357;
    const SECRET_MLRS_HP = 69;
    const SECRET_BUDGET = 19.75;

    const base = createMatch({ seed: 999, flatTerrain: true });
    const snap = base.exportSnapshot();
    const engine = restoreMatch({
      ...snap,
      state: {
        ...snap.state,
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
        deploymentZones: {
          north: { id: 'dz-north', center: { x: 0, z: 65 }, radiusMeters: 60, createdOnTurn: 1 },
          south: { id: 'dz-south', center: { x: 0, z: -65 }, radiusMeters: 60, createdOnTurn: 1 },
        },
        units: [
          {
            id: 'north-howitzer',
            side: 'north',
            unitClass: 'howitzer',
            x: -20,
            z: -70,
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
            x: 25,
            z: -60,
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
            x: SECRET_HOW_X,
            z: SECRET_HOW_Z,
            hp: SECRET_HOW_HP,
            remainingBudgetMeters: SECRET_BUDGET,
            needsReload: false,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 2,
            lastFiredPosition: { x: SECRET_HOW_X, z: SECRET_HOW_Z },
            destroyedOnTurn: null,
          },
          {
            id: 'south-mlrs',
            side: 'south',
            unitClass: 'mlrs',
            x: SECRET_MLRS_X,
            z: SECRET_MLRS_Z,
            hp: SECRET_MLRS_HP,
            remainingBudgetMeters: SECRET_BUDGET,
            needsReload: true,
            isPinned: false,
            fireActionSpent: false,
            counterBatteryLockLevel: 3,
            lastFiredPosition: { x: SECRET_MLRS_X, z: SECRET_MLRS_Z },
            destroyedOnTurn: null,
          },
        ],
      },
    });
    // Recruit, because Standard would rather reload and hide these two exposed Units than fire.
    // This check compares bare numbers, so the seed must keep whole secret coordinates and HP apart from
    // public values such as crater grid indices (`dirtyRect`) and friendly HP.
    const southAi = createAiCommander({ side: 'south', difficulty: 'recruit', seed: 1022 });

    const assertNoHiddenEnemyLeaks = (
      label: string,
      payload: unknown,
      livingSecrets: ReadonlyArray<{ x: number; z: number; hp: number }>,
    ): void => {
      const json = JSON.stringify(payload);
      const parsed: unknown = JSON.parse(json);
      const numbers = collectAllNumbers(parsed);
      const keys = collectAllObjectKeys(parsed);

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

    const getLivingSouthSecrets = () =>
      engine
        .getFactionView('south')
        .friendlyUnits.filter((u) => !u.destroyed)
        .map((u) => ({ x: u.position.x, z: u.position.z, hp: u.hp }));

    // 1. Initial FactionView('north')
    const initialNorthView = engine.getFactionView('north');
    assertNoHiddenEnemyLeaks('initial FactionView', initialNorthView, getLivingSouthSecrets());
    for (const opp of initialNorthView.opposingUnits) {
      expect(Object.keys(opp).sort()).toEqual(['id', 'unitClass', 'visibility']);
      expect(opp.visibility).toBe('hidden');
    }

    // 2. Partial Splash hit
    const splashAim = solveFlatZeroWindAimAt45(
      'howitzer',
      -20,
      -70,
      SECRET_HOW_X - 6,
      SECRET_HOW_Z - 5,
    );
    const splashRes = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: splashAim,
    });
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
    for (const evt of splashRes.timeline.events) {
      if (evt.type === 'projectile_impacted') {
        expect(evt.friendlyDamage.every((r) => r.unitId.startsWith('north-'))).toBe(true);
        if (evt.craterPatch) {
          assertNoHiddenEnemyLeaks('splash CraterPatch', evt.craterPatch, getLivingSouthSecrets());
        }
      }
    }
    assertNoHiddenEnemyLeaks('splash timeline', splashRes.timeline, getLivingSouthSecrets());
    assertNoHiddenEnemyLeaks('splash post-view', splashRes.view, getLivingSouthSecrets());

    // 3. Incoming South AI turn
    engine.dispatch('north', { type: 'end_turn' });
    southAi.playTurn(engine);
    const southIncoming1 = engine.getIncomingTimeline('north')!;
    const southLaunches = southIncoming1.events.filter((e) => e.type === 'projectile_launched');
    expect(southLaunches.length).toBeGreaterThan(0);
    for (const launch of southLaunches) {
      expect(launch.visibility).toBe('masked_incoming');
      const launchKeys = Object.keys(launch);
      expect(launchKeys).not.toContain('origin');
      expect(launchKeys).not.toContain('initialVelocity');
      expect(launchKeys).not.toContain('unitId');
      expect(launchKeys).not.toContain('launchTimeSec');
    }
    assertNoHiddenEnemyLeaks('incoming South timeline', southIncoming1, getLivingSouthSecrets());
    assertNoHiddenEnemyLeaks('incoming South post-view', engine.getFactionView('north'), getLivingSouthSecrets());

    // 4. North MLRS 6-rocket Salvo saturating near hidden South MLRS
    const salvoAim = solveFlatZeroWindAimAt45(
      'mlrs',
      25,
      -60,
      SECRET_MLRS_X + 5,
      SECRET_MLRS_Z - 4,
    );
    const salvoRes = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-mlrs',
      aim: salvoAim,
    });
    expect(salvoRes.ok).toBe(true);
    if (!salvoRes.ok) return;

    assertNoHiddenEnemyLeaks('MLRS salvo timeline', salvoRes.timeline, getLivingSouthSecrets());
    assertNoHiddenEnemyLeaks('MLRS salvo post-view', salvoRes.view, getLivingSouthSecrets());
    for (const evt of salvoRes.timeline.events) {
      if (evt.type === 'projectile_impacted') {
        expect(evt.friendlyDamage.every((r) => r.unitId.startsWith('north-'))).toBe(true);
        if (evt.craterPatch) {
          assertNoHiddenEnemyLeaks('MLRS CraterPatch', evt.craterPatch, getLivingSouthSecrets());
        }
      }
    }

    // 5. North clean miss on Turn 3 -> zero Impact Contacts added, zero hidden leaks
    engine.dispatch('north', { type: 'end_turn' });
    southAi.playTurn(engine);
    assertNoHiddenEnemyLeaks(
      'incoming South turn 2',
      engine.getIncomingTimeline('north'),
      getLivingSouthSecrets(),
    );

    const missAim = solveFlatZeroWindAimAt45('howitzer', -20, -70, -90, 10);
    const missRes = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: missAim,
    });
    expect(missRes.ok).toBe(true);
    if (!missRes.ok) return;
    expect(missRes.timeline.events.some((e) => e.type === 'impact_contact_plotted')).toBe(false);
    assertNoHiddenEnemyLeaks('miss timeline', missRes.timeline, getLivingSouthSecrets());
    assertNoHiddenEnemyLeaks('miss post-view', missRes.view, getLivingSouthSecrets());
  });

  it('enforces Fair AI non-interference: moving hidden North Units without changing FactionView(south) produces identical AI decisions', () => {
    const base = createMatch({ seed: 4242, archetype: 'twin_ridges_valley' });
    base.dispatch('north', { type: 'end_turn' });
    const snapA = base.exportSnapshot();

    const snapB: MatchSnapshot = JSON.parse(JSON.stringify(snapA)) as MatchSnapshot;
    const rawUnits = snapB.state.units as Array<{ side: string; x: number; z: number }>;
    for (const u of rawUnits) {
      if (u.side === 'north') {
        u.x = Math.max(-100, Math.min(100, u.x + 18));
        u.z = Math.max(-100, Math.min(-20, u.z - 12));
      }
    }

    const engineA = restoreMatch(snapA);
    const engineB = restoreMatch(snapB);
    expect(engineA.getFactionView('south')).toEqual(engineB.getFactionView('south'));

    const aiA = createAiCommander({ side: 'south', seed: 4242 });
    const aiB = createAiCommander({ side: 'south', seed: 4242 });
    aiA.playTurn(engineA);
    aiB.playTurn(engineB);

    const launchesA = engineA
      .getIncomingTimeline('north')!
      .events.filter(
        (e): e is MaskedProjectileLaunchedEvent =>
          e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
      );
    const launchesB = engineB
      .getIncomingTimeline('north')!
      .events.filter(
        (e): e is MaskedProjectileLaunchedEvent =>
          e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
      );
    expect(launchesA.length).toBeGreaterThan(0);
    expect(launchesA).toEqual(launchesB);
  });

  it('enforces ADR-0001 non-interference for Scoots and Pinned state: hidden living opposing Units never leak via move rejections, path costs, or isPinned (#128)', () => {
    const howBudget = UNIT_PROFILES.howitzer.movementBudgetMeters;
    const baseA = createZeroWindFlatMatch([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -30, z: -50, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 30, z: -50, hp: 70 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 40, z: 70, hp: 100 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -40, z: 70, hp: 70 },
    ]);

    // Match B places living hidden South Units directly on top of North's path/destination and
    // adjacent to north-mlrs, while keeping North's FactionView identical.
    const baseB = createZeroWindFlatMatch([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -30, z: -50, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 30, z: -50, hp: 70 },
      // Right on the destination (-30 + howBudget, -50) of north-howitzer's full-budget Scoot
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: -30 + howBudget, z: -50, hp: 100 },
      // Directly on the midpoint of north-howitzer's path (and another test checks north-mlrs too)
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -30 + howBudget * 0.5, z: -50, hp: 70 },
    ]);

    expect(baseA.getFactionView('north')).toEqual(baseB.getFactionView('north'));

    const fieldA = computeScootField(baseA.getFactionView('north'), 'north-howitzer');
    const fieldB = computeScootField(baseB.getFactionView('north'), 'north-howitzer');
    expect(fieldA.isPinned).toBe(false);
    expect(fieldB.isPinned).toBe(false);

    // 1. Over-budget move past the hidden enemy must return the exact same rejection code (`insufficient_budget`)
    const overDest = { x: -30 + howBudget + 10, z: -50 };
    const overA = baseA.dispatch('north', { type: 'move', unitId: 'north-howitzer', destination: overDest });
    const overB = baseB.dispatch('north', { type: 'move', unitId: 'north-howitzer', destination: overDest });
    expect(overA).toEqual(overB);
    expect(overA.ok).toBe(false);
    if (!overA.ok) expect(overA.code).toBe('insufficient_budget');

    // 2. Full-budget Scoot passing through hidden south-mlrs and landing on hidden south-howitzer
    const dest = { x: -30 + howBudget, z: -50 };
    expect(sampleScootPath(fieldA, dest)).toEqual(sampleScootPath(fieldB, dest));
    const moveA = baseA.dispatch('north', { type: 'move', unitId: 'north-howitzer', destination: dest });
    const moveB = baseB.dispatch('north', { type: 'move', unitId: 'north-howitzer', destination: dest });
    expect(moveA.ok).toBe(true);
    expect(moveB.ok).toBe(true);
    expect(moveA).toEqual(moveB);

    // 3. Symmetric check: South moving directly onto a hidden living North Unit succeeds identically
    expect(baseA.dispatch('north', { type: 'end_turn' }).ok).toBe(true);
    expect(baseB.dispatch('north', { type: 'end_turn' }).ok).toBe(true);

    const southStartA = createZeroWindFlatMatch([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -40, z: -70, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 40, z: -70, hp: 70 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 0, z: 50, hp: 100 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: 40, z: 50, hp: 70 },
    ]);
    const southStartB = createZeroWindFlatMatch([
      // Hidden North Howitzer right at South's destination (10, 50)
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 10, z: 50, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 40, z: -70, hp: 70 },
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 0, z: 50, hp: 100 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: 40, z: 50, hp: 70 },
    ]);
    expect(southStartA.dispatch('north', { type: 'end_turn' }).ok).toBe(true);
    expect(southStartB.dispatch('north', { type: 'end_turn' }).ok).toBe(true);
    expect(southStartA.getFactionView('south')).toEqual(southStartB.getFactionView('south'));

    const southMoveA = southStartA.dispatch('south', {
      type: 'move',
      unitId: 'south-howitzer',
      destination: { x: 10, z: 50 },
    });
    const southMoveB = southStartB.dispatch('south', {
      type: 'move',
      unitId: 'south-howitzer',
      destination: { x: 10, z: 50 },
    });
    expect(southMoveA.ok).toBe(true);
    expect(southMoveB.ok).toBe(true);
    expect(southMoveA).toEqual(southMoveB);

    // 4. Hidden living enemy standing in the only exit of a steep-walled alcove must NOT set isPinned
    const verts = 129;
    const heights = new Float32Array(verts * verts);
    const pitCx = -29;
    const pitCz = -49;
    for (let iz = 0; iz < verts; iz += 1) {
      const wz = -128 + iz * 2;
      for (let ix = 0; ix < verts; ix += 1) {
        const wx = -128 + ix * 2;
        const dist = Math.hypot(wx - pitCx, wz - pitCz);
        // Enclose all sides EXCEPT East (wx > pitCx and |wz - pitCz| <= 2.5)
        const inEastExit = wx > pitCx && Math.abs(wz - pitCz) <= 2.5;
        if (dist > 2.2 && dist < 8.5 && !inEastExit) {
          heights[iz * verts + ix] = 6.0;
        }
      }
    }
    const alcoveSnap = createZeroWindFlatMatch([
      { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: pitCx, z: pitCz, hp: 100 },
      { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 40, z: -50, hp: 70 },
      // Living hidden South unit blocking the single East exit cell at (pitCx + 2, pitCz)
      { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: pitCx + 2, z: pitCz, hp: 100 },
      { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -40, z: 70, hp: 70 },
    ]).exportSnapshot();
    const alcoveEngine = restoreMatch({
      ...alcoveSnap,
      state: {
        ...alcoveSnap.state,
        initialHeights: Array.from(heights),
        heights: Array.from(heights),
      },
    });
    const alcoveView = alcoveEngine.getFactionView('north');
    expect(alcoveView.friendlyUnits.find((u) => u.id === 'north-howitzer')!.isPinned).toBe(false);
    expect(computeScootField(alcoveView, 'north-howitzer').isPinned).toBe(false);
  });
});
