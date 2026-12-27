import { describe, expect, it } from 'vitest';
import {
  BATTLEFIELD_CONFIG,
  UNIT_PROFILES,
  type MatchSnapshot,
  type UnitMovedEvent,
} from '../../src/contracts/sim';
import { computeScootField, createMatch, restoreMatch, sampleScootPath } from '../../src/sim';

function createScootFixture(options: {
  units: Array<{
    id: string;
    side: 'north' | 'south';
    unitClass: 'howitzer' | 'mlrs';
    x: number;
    z: number;
    hp?: number;
    remainingBudgetMeters?: number;
    lastFiredPosition?: { x: number; z: number } | null;
  }>;
  initialHeights?: Float32Array;
  heights?: Float32Array;
}): ReturnType<typeof restoreMatch> {
  const base = createMatch({ seed: 37, flatTerrain: true });
  const snap = base.exportSnapshot();
  const units = options.units.map((u) => {
    const profile = UNIT_PROFILES[u.unitClass];
    const hp = u.hp ?? profile.maxHp;
    return {
      id: u.id,
      side: u.side,
      unitClass: u.unitClass,
      x: u.x,
      z: u.z,
      hp,
      remainingBudgetMeters: u.remainingBudgetMeters ?? 0,
      needsReload: false,
      isPinned: false,
      fireActionSpent: false,
      counterBatteryLockLevel: 1,
      lastFiredPosition: u.lastFiredPosition ?? null,
      destroyedOnTurn: hp <= 0 ? 1 : null,
    };
  });

  const modified: MatchSnapshot = {
    ...snap,
    state: {
      ...snap.state,
      wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
      previousWind: null,
      ...(options.initialHeights
        ? { initialHeights: Array.from(options.initialHeights) }
        : {}),
      ...(options.heights ? { heights: Array.from(options.heights) } : {}),
      units,
    },
  };
  return restoreMatch(modified);
}

describe('Shoot-and-Scoot Dijkstra traversal, rough Crater ground, >32° slopes, and Pinned state (#37)', () => {
  it(`computes deterministic <1 ms Dijkstra ScootField and O(path-length) hover paths matching Howitzer (${UNIT_PROFILES.howitzer.movementBudgetMeters} m) and MLRS (${UNIT_PROFILES.mlrs.movementBudgetMeters} m) Movement Budgets`, () => {
    const engine = createScootFixture({
      units: [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -30, z: -50 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 30, z: -50 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 30, z: 70 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -30, z: 70 },
      ],
    });
    const view = engine.getFactionView('north');

    const howField = computeScootField(view, 'north-howitzer');
    const mlrsField = computeScootField(view, 'north-mlrs');

    expect(howField.unitId).toBe('north-howitzer');
    expect(howField.gridCells).toBe(BATTLEFIELD_CONFIG.gridCells);
    expect(howField.cellSizeMeters).toBe(BATTLEFIELD_CONFIG.cellSizeMeters);
    const howBudget = UNIT_PROFILES.howitzer.movementBudgetMeters;
    const mlrsBudget = UNIT_PROFILES.mlrs.movementBudgetMeters;
    expect(howField.isPinned).toBe(false);
    expect(howField.costGrid.length).toBe(128 * 128);
    expect([howField.remainingBudgetMeters, howField.topUpBudgetMeters, howField.reachBudgetMeters]).toEqual([
      0,
      howBudget,
      howBudget,
    ]);
    expect(howField.roughMask.length).toBe(128 * 128);
    expect(howField.perimeterPolylines.length).toBeGreaterThanOrEqual(1);
    for (const poly of howField.perimeterPolylines) {
      expect(poly.length).toBeGreaterThanOrEqual(4);
      // Closed polyline
      expect(poly[0]).toEqual(poly[poly.length - 1]);
    }

    // Exact straight-line East move on flat terrain, 6 m short of the Howitzer budget
    const howDist = howBudget - 6;
    const sampleHow = sampleScootPath(howField, { x: -30 + howDist, z: -50 });
    expect(sampleHow.valid).toBe(true);
    expect(sampleHow.costMeters).toBeCloseTo(howDist, 2);
    expect(sampleHow.remainingBudgetMeters).toBeCloseTo(6, 2);
    expect(sampleHow.commandPipCost).toBe(1);
    expect(sampleHow.waypoints.length).toBeGreaterThanOrEqual(2);
    expect(sampleHow.waypoints[0]).toEqual({ x: -30, y: 0, z: -50 });
    expect(sampleHow.waypoints[sampleHow.waypoints.length - 1]).toEqual({
      x: -30 + howDist,
      y: 0,
      z: -50,
    });

    // Beyond the Howitzer budget is invalid in sampleScootPath, but a longer move is within the MLRS budget
    const howOver = sampleScootPath(howField, { x: -30 + howBudget + 2, z: -50 });
    expect(howOver.valid).toBe(false);

    const mlrsDist = mlrsBudget - 4;
    expect(mlrsDist).toBeGreaterThan(howBudget);
    const mlrsSample = sampleScootPath(mlrsField, { x: 30 + mlrsDist, z: -50 });
    expect(mlrsSample.valid).toBe(true);
    expect(mlrsSample.costMeters).toBeCloseTo(mlrsDist, 2);
    expect(mlrsSample.remainingBudgetMeters).toBeCloseTo(4, 2);

    // Determinism across repeated calls
    const howField2 = computeScootField(view, 'north-howitzer');
    expect(Array.from(howField2.costGrid)).toEqual(Array.from(howField.costGrid));
    expect(howField2.perimeterPolylines).toEqual(howField.perimeterPolylines);

    // Performance budget: < 1 ms Dijkstra computeScootField on 128x128 grid (measured via median after JIT warmup
    // so parallel CI worker preemption cannot produce false negatives)
    for (let i = 0; i < 15; i += 1) {
      computeScootField(view, 'north-mlrs');
    }
    const samplesMs: number[] = [];
    for (let i = 0; i < 31; i += 1) {
      const t0 = performance.now();
      computeScootField(view, 'north-mlrs');
      samplesMs.push(performance.now() - t0);
    }
    samplesMs.sort((a, b) => a - b);
    const medianMs = samplesMs[Math.floor(samplesMs.length / 2)]!;
    expect(medianMs).toBeLessThan(1.0);
  });

  it('applies 1.75x rough ground movement cost across cratered cells (|Δh| >= 0.25 m) and 3D surface slope distance', () => {
    const verts = BATTLEFIELD_CONFIG.gridVertices;
    const initialHeights = new Float32Array(verts * verts);
    const heights = new Float32Array(verts * verts);

    // Lower a wide flat terrace by -0.5 m across x in [-20, -10] so slope is gentle (<= 14°)
    // while |Δh| = 0.5 m >= 0.25 m marks rough cratered ground (1.75x cost)
    for (let iz = 0; iz < verts; iz += 1) {
      for (let ix = 0; ix < verts; ix += 1) {
        const wx = -128 + ix * 2;
        if (wx >= -20 && wx <= -10) {
          heights[iz * verts + ix] = -0.5;
        } else if (wx === -22 || wx === -8) {
          heights[iz * verts + ix] = -0.25;
        }
      }
    }

    const roughEngine = createScootFixture({
      units: [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 40, z: -50 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: -29, z: -49 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 30, z: 70 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -30, z: 70 },
      ],
      initialHeights,
      heights,
    });

    const flatEngine = createScootFixture({
      units: [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 40, z: -50 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: -29, z: -49 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 30, z: 70 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -30, z: 70 },
      ],
    });

    // The MLRS is the mover here: its Movement Budget covers the ~1.75x rough-ground crossing below.
    const roughField = computeScootField(roughEngine.getFactionView('north'), 'north-mlrs');
    const flatField = computeScootField(flatEngine.getFactionView('north'), 'north-mlrs');

    // Cell inside depressed rough terrace (wx = -15, wz = -49 -> ix = 56, iz = 39) is flagged rough
    const roughIx = Math.floor((-15 + 128) / 2);
    const roughIz = Math.floor((-49 + 128) / 2);
    expect(roughField.roughMask[roughIz * 128 + roughIx]).toBe(1);
    expect(flatField.roughMask[roughIz * 128 + roughIx]).toBe(0);

    // Moving 16 m East from (-29, -49) to (-13, -49) crosses rough cells -> strictly higher cost (~1.75x on rough span)
    const roughSample = sampleScootPath(roughField, { x: -13, z: -49 });
    const flatSample = sampleScootPath(flatField, { x: -13, z: -49 });
    expect(roughSample.valid).toBe(true);
    expect(flatSample.valid).toBe(true);
    expect(flatSample.costMeters).toBeCloseTo(16, 1);
    // Crossing ~8 m of rough ground adds ~0.75 * 8 = ~6 m extra cost
    expect(roughSample.costMeters).toBeGreaterThan(21);
    expect(roughSample.costMeters).toBeLessThan(26);
    expect(roughSample.costMeters).toBeLessThanOrEqual(UNIT_PROFILES.mlrs.movementBudgetMeters);

    // Also verify a real carved Howitzer crater marks roughMask cells and remains traversable (< 28° single crater)
    const craterMatch = createMatch({ seed: 37, flatTerrain: true });
    const shooter = craterMatch.getFactionView('north').friendlyUnits[0]!;
    const fired = craterMatch.dispatch('north', {
      type: 'fire',
      unitId: shooter.id,
      aim: { azimuthDeg: 180, elevationDeg: 75, powerPct: 5 },
    });
    expect(fired.ok).toBe(true);
    if (!fired.ok) return;
    const postCraterField = computeScootField(fired.view, shooter.id);
    let roughCellCount = 0;
    for (let i = 0; i < postCraterField.roughMask.length; i += 1) {
      if (postCraterField.roughMask[i] === 1) roughCellCount += 1;
    }
    expect(roughCellCount).toBeGreaterThan(10);
  });

  it('blocks >32° slopes with steepEdges, detours around steep walls, and enforces 2.5 m collision footprints against living Units and Destroyed wrecks', () => {
    const verts = BATTLEFIELD_CONFIG.gridVertices;
    const heights = new Float32Array(verts * verts);

    // Build a steep cliff (> 32°) along x = -20 for z in [-56, -44]:
    // Raising vertices at wx >= -20 within z in [-56, -44] by +4.0 m over 2 m gives atan(4/2) = 63.4° > 32°
    for (let iz = 0; iz < verts; iz += 1) {
      const wz = -128 + iz * 2;
      if (wz < -56 || wz > -44) continue;
      for (let ix = 0; ix < verts; ix += 1) {
        const wx = -128 + ix * 2;
        if (wx >= -20 && wx <= -16) {
          heights[iz * verts + ix] = 4.0;
        }
      }
    }

    const engine = createScootFixture({
      units: [
        // The MLRS is the mover here: its Movement Budget covers the detours below.
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: -29, z: -49 },
        // Place friendly Howitzer directly South at (-29, -39) (10 m away) to test living Unit collision
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -29, z: -39 },
        // Place Destroyed enemy wreck at (-39, -49) (10 m West) to test wreck collision
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -39, z: -49, hp: 0 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 50, z: 70 },
      ],
      initialHeights: heights,
      heights,
    });

    const view = engine.getFactionView('north');
    const field = computeScootField(view, 'north-mlrs');

    expect(field.isPinned).toBe(false);
    expect(field.steepEdges.length).toBeGreaterThan(0);

    // Destination directly on top of the steep cliff face is invalid / unreachable
    const onCliff = sampleScootPath(field, { x: -19, z: -49 });
    expect(onCliff.valid).toBe(false);

    // Destination behind the wall at (-11, -49) IS reachable by detouring around z < -56 or z > -44,
    // costing strictly more than the 18 m straight-line distance
    const behindWall = sampleScootPath(field, { x: -11, z: -49 });
    expect(behindWall.valid).toBe(true);
    expect(behindWall.costMeters).toBeGreaterThan(20);
    expect(behindWall.costMeters).toBeLessThanOrEqual(UNIT_PROFILES.mlrs.movementBudgetMeters);

    // Destination overlapping living friendly Howitzer (within 5 m center-to-center = 2 * 2.5 m) is blocked
    expect(sampleScootPath(field, { x: -29, z: -39 }).valid).toBe(false);
    expect(sampleScootPath(field, { x: -29, z: -42 }).valid).toBe(false); // 3 m < 5 m

    // Destination overlapping Destroyed wreck at (-39, -49) is blocked
    expect(sampleScootPath(field, { x: -39, z: -49 }).valid).toBe(false);
    expect(sampleScootPath(field, { x: -36, z: -49 }).valid).toBe(false); // 3 m < 5 m

    // Clear of the wreck (> 5 m away) is reachable by detouring around it
    const pastWreck = sampleScootPath(field, { x: -49, z: -49 });
    expect(pastWreck.valid).toBe(true);
    expect(pastWreck.costMeters).toBeGreaterThan(20);
  });

  it('detects Pinned state when enclosed by >32° slopes on all sides, rejects move with unit_pinned, while still allowing aim and fire', () => {
    const verts = BATTLEFIELD_CONFIG.gridVertices;
    const heights = new Float32Array(verts * verts);

    // Enclose north-howitzer at (-29, -49) inside a deep pit surrounded on all sides by > 55° walls
    const pitCx = -29;
    const pitCz = -49;
    for (let iz = 0; iz < verts; iz += 1) {
      const wz = -128 + iz * 2;
      for (let ix = 0; ix < verts; ix += 1) {
        const wx = -128 + ix * 2;
        const dist = Math.hypot(wx - pitCx, wz - pitCz);
        if (dist > 2.2 && dist < 8.5) {
          heights[iz * verts + ix] = 6.0;
        }
      }
    }

    const engine = createScootFixture({
      units: [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: pitCx, z: pitCz },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 40, z: -50 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 40, z: 70 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -40, z: 70 },
      ],
      initialHeights: heights,
      heights,
    });

    const view = engine.getFactionView('north');
    const howitzer = view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    expect(howitzer.isPinned).toBe(true);

    const field = computeScootField(view, 'north-howitzer');
    expect(field.isPinned).toBe(true);
    expect(field.perimeterPolylines).toEqual([]);
    expect(field.steepEdges.length).toBeGreaterThan(0);

    // Moving a Pinned unit returns typed rejection `unit_pinned`
    const moveRes = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: { x: pitCx + 10, z: pitCz },
    });
    expect(moveRes.ok).toBe(false);
    if (!moveRes.ok) {
      expect(moveRes.code).toBe('unit_pinned');
    }

    // Pinned unit MUST still be able to aim and fire normally!
    const fireRes = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 68, powerPct: 50 },
    });
    expect(fireRes.ok).toBe(true);
  });

  it('resolves authoritative move commands with split pre/post-fire Movement Budget, zero carryover, and typed rejection codes', () => {
    const engine = createScootFixture({
      units: [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -30, z: -50 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 30, z: -50 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 30, z: 70 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -30, z: 70 },
      ],
    });

    // 1. Out-of-bounds rejection (outside [-120, +120])
    const oob = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: { x: -125, z: -50 },
    });
    expect(oob.ok).toBe(false);
    if (!oob.ok) expect(oob.code).toBe('out_of_bounds');

    const howBudget = UNIT_PROFILES.howitzer.movementBudgetMeters;
    const lockResetRing = UNIT_PROFILES.howitzer.scootClearanceDistanceMeters;
    const move1Dist = 6;
    const move2Dist = lockResetRing + 1;
    const move3Dist = howBudget - move1Dist - move2Dist;
    expect(move3Dist).toBeGreaterThan(0);

    // 2. Insufficient budget rejection (flat reachable ground 40 m away > Howitzer budget)
    expect(40).toBeGreaterThan(howBudget);
    const overBudget = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: { x: 10, z: -50 },
    });
    expect(overBudget.ok).toBe(false);
    if (!overBudget.ok) expect(overBudget.code).toBe('insufficient_budget');

    // 3. Rejected moves spent no Command Pip
    expect(engine.getFactionView('north').remainingCommandPips).toBe(3);

    // 4. Pre-fire Move 1: 6 m East (-30 -> -24) -> 1 Command Pip buys the whole budget, the rest stays
    const firedX = -30 + move1Dist;
    const move1 = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: { x: firedX, z: -50 },
    });
    expect(move1.ok).toBe(true);
    if (!move1.ok) return;

    const moveEvt1 = move1.timeline.events.find(
      (e): e is UnitMovedEvent => e.type === 'unit_moved',
    );
    expect(moveEvt1).toBeDefined();
    expect(moveEvt1!.unitId).toBe('north-howitzer');
    expect(moveEvt1!.costMeters).toBeCloseTo(move1Dist, 2);
    expect(moveEvt1!.remainingBudgetMeters).toBeCloseTo(howBudget - move1Dist, 2);
    expect(moveEvt1!.durationSec).toBeGreaterThan(0);
    expect(moveEvt1!.waypoints[0]).toEqual({ x: -30, y: 0, z: -50 });
    expect(moveEvt1!.waypoints[moveEvt1!.waypoints.length - 1]).toEqual({ x: firedX, y: 0, z: -50 });
    expect(moveEvt1!.commandPipCost).toBe(1);
    expect(move1.view.remainingCommandPips).toBe(2);

    // 5. Fire mid-turn from (-24, -50) -> preserves the remaining Movement Budget
    const fired = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 40 },
    });
    expect(fired.ok).toBe(true);
    if (!fired.ok) return;
    const postFireHow = fired.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    expect(postFireHow.remainingBudgetMeters).toBeCloseTo(howBudget - move1Dist, 2);
    expect(postFireHow.lastFiredPosition).toEqual({ x: firedX, z: -50 });
    expect(postFireHow.lockResetCleared).toBe(false);

    // 6. Post-fire Move 2: 1 m past the Lock Reset ring East -> clears the Lock Reset ring!
    const move2X = firedX + move2Dist;
    const move2 = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: { x: move2X, z: -50 },
    });
    expect(move2.ok).toBe(true);
    if (!move2.ok) return;
    const moveEvt2 = move2.timeline.events.find(
      (e): e is UnitMovedEvent => e.type === 'unit_moved',
    )!;
    expect(moveEvt2.costMeters).toBeCloseTo(move2Dist, 2);
    expect(moveEvt2.remainingBudgetMeters).toBeCloseTo(move3Dist, 2);
    expect(moveEvt2.lockResetCleared).toBe(true);
    expect(moveEvt2.commandPipCost).toBe(0);

    // 7. Post-fire Move 3: spend the exact remaining budget -> 0 m left, NOT Pinned!
    const finalX = move2X + move3Dist;
    const move3 = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: { x: finalX, z: -50 },
    });
    expect(move3.ok).toBe(true);
    if (!move3.ok) return;
    const depletedHow = move3.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    expect(depletedHow.remainingBudgetMeters).toBeCloseTo(0, 2);
    expect(depletedHow.isPinned).toBe(false);

    // Fire + Scoot spent two Command Pips. The MLRS takes the third, so no top-up is left (and the
    // Unit is not unit_pinned)
    expect(
      engine.dispatch('north', { type: 'move', unitId: 'north-mlrs', destination: { x: 30, z: -55 } }).ok,
    ).toBe(true);
    const overAfterDeplete = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: { x: finalX + 2, z: -50 },
    });
    expect(overAfterDeplete.ok).toBe(false);
    if (!overAfterDeplete.ok) expect(overAfterDeplete.code).toBe('insufficient_command_pips');

    // 8. End Turn + South Turn -> a fresh pool, and no Movement Budget until a Pip buys it (zero carryover!)
    expect(engine.dispatch('north', { type: 'end_turn' }).ok).toBe(true);
    expect(engine.dispatch('south', { type: 'end_turn' }).ok).toBe(true);
    const nextTurnView = engine.getFactionView('north');
    const turn2How = nextTurnView.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    expect(turn2How.remainingBudgetMeters).toBe(0);
    expect(nextTurnView.remainingCommandPips).toBe(3);
    expect(turn2How.position.x).toBeCloseTo(finalX, 4);
  });

  it('rejects move onto an occupied collision footprint with unreachable_destination', () => {
    const engine = createScootFixture({
      units: [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -30, z: -50 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: -20, z: -50 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 30, z: 70 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -30, z: 70 },
      ],
    });

    const res = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: { x: -20, z: -50 },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.code).toBe('unreachable_destination');
    }
  });

  it('accounts for 3D surface slope distance on traversable <=32° ramps and allows an MLRS to Scoot with an empty rack', () => {
    const verts = BATTLEFIELD_CONFIG.gridVertices;
    const heights = new Float32Array(verts * verts);
    for (let iz = 0; iz < verts; iz += 1) {
      for (let ix = 0; ix < verts; ix += 1) {
        const wx = -128 + ix * 2;
        if (wx >= -30) {
          heights[iz * verts + ix] = Math.min(35, (wx + 30) * 0.4);
        }
      }
    }

    const engine = createScootFixture({
      units: [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -30, z: -50 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: -30, z: -10 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 30, z: 70 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -30, z: 70 },
      ],
      initialHeights: heights,
      heights,
    });

    const field = computeScootField(engine.getFactionView('north'), 'north-howitzer');
    const sample = sampleScootPath(field, { x: -20, z: -50 });
    expect(sample.valid).toBe(true);
    expect(sample.costMeters).toBeCloseTo(Math.hypot(10, 4), 1);
    expect(sample.waypoints[sample.waypoints.length - 1]!.y).toBeCloseTo(4, 2);

    // Fire MLRS on Turn 1 -> its rack is empty; on Turn 2 it cannot fire (`needs_reload`), but CAN Scoot
    const fired = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-mlrs',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 40 },
    });
    expect(fired.ok).toBe(true);
    expect(engine.dispatch('north', { type: 'end_turn' }).ok).toBe(true);
    expect(engine.dispatch('south', { type: 'end_turn' }).ok).toBe(true);
    const turn2 = engine.getFactionView('north');
    const mlrs = turn2.friendlyUnits.find((u) => u.id === 'north-mlrs')!;
    expect(mlrs.needsReload).toBe(true);

    const blockedFire = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-mlrs',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 40 },
    });
    expect(blockedFire.ok).toBe(false);
    if (!blockedFire.ok) expect(blockedFire.code).toBe('needs_reload');

    const scootWithEmptyRack = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-mlrs',
      destination: { x: -10, z: -10 },
    });
    expect(scootWithEmptyRack.ok).toBe(true);
    if (!scootWithEmptyRack.ok) return;
    expect(
      scootWithEmptyRack.view.friendlyUnits.find((u) => u.id === 'north-mlrs')!.position.x,
    ).toBeCloseTo(-10, 3);
  });

  it('ignores hidden living opposing Units along or at a Scoot destination so preview and engine match identically (#128)', () => {
    const howBudget = UNIT_PROFILES.howitzer.movementBudgetMeters;

    // 1. Hidden living enemy standing directly along a full-budget straight Scoot path
    const alongDest = { x: -30 + howBudget, z: -50 };
    const withEnemyAlong = createScootFixture({
      units: [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -30, z: -50 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 30, z: -50 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 30, z: 70 },
        // Directly in the middle of north-howitzer's straight path to alongDest
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -30 + howBudget * 0.5, z: -50 },
      ],
    });
    const withoutEnemyAlong = createScootFixture({
      units: [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -30, z: -50 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 30, z: -50 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 30, z: 70 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -30, z: 70 },
      ],
    });

    const alongPreview = sampleScootPath(
      computeScootField(withEnemyAlong.getFactionView('north'), 'north-howitzer'),
      alongDest,
    );
    expect(alongPreview.valid).toBe(true);

    const alongMoveWith = withEnemyAlong.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: alongDest,
    });
    const alongMoveWithout = withoutEnemyAlong.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: alongDest,
    });
    expect(alongMoveWith.ok).toBe(true);
    expect(alongMoveWithout.ok).toBe(true);
    if (!alongMoveWith.ok || !alongMoveWithout.ok) return;
    expect(alongMoveWith.timeline).toEqual(alongMoveWithout.timeline);
    const alongEvt = alongMoveWith.timeline.events.find(
      (e): e is UnitMovedEvent => e.type === 'unit_moved',
    )!;
    expect(alongEvt.costMeters).toBeCloseTo(alongPreview.costMeters, 4);
    expect(alongEvt.waypoints).toEqual(alongPreview.waypoints);

    // 2. Hidden living enemy standing right at the Scoot destination (0 m and 2 m clearance)
    for (const enemyOffsetX of [0, 2]) {
      const dest = { x: -20, z: -50 };
      const withEnemyAtDest = createScootFixture({
        units: [
          { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -30, z: -50 },
          { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 30, z: -50 },
          { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 30, z: 70 },
          { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: dest.x + enemyOffsetX, z: dest.z },
        ],
      });
      const preview = sampleScootPath(
        computeScootField(withEnemyAtDest.getFactionView('north'), 'north-howitzer'),
        dest,
      );
      expect(preview.valid).toBe(true);

      const moveRes = withEnemyAtDest.dispatch('north', {
        type: 'move',
        unitId: 'north-howitzer',
        destination: dest,
      });
      expect(moveRes.ok).toBe(true);
      if (!moveRes.ok) return;
      const evt = moveRes.timeline.events.find(
        (e): e is UnitMovedEvent => e.type === 'unit_moved',
      )!;
      expect(evt.costMeters).toBeCloseTo(preview.costMeters, 4);
      expect(evt.waypoints).toEqual(preview.waypoints);
      const moved = moveRes.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
      expect(moved.position.x).toBeCloseTo(dest.x, 4);
      expect(moved.position.z).toBeCloseTo(dest.z, 4);
    }

    // 3. Visible Destroyed opposing wreck at destination still blocks both preview and authoritative move
    const withWreckAtDest = createScootFixture({
      units: [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -30, z: -50 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 30, z: -50 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 30, z: 70 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -20, z: -50, hp: 0 },
      ],
    });
    const wreckPreview = sampleScootPath(
      computeScootField(withWreckAtDest.getFactionView('north'), 'north-howitzer'),
      { x: -20, z: -50 },
    );
    expect(wreckPreview.valid).toBe(false);
    const wreckMove = withWreckAtDest.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: { x: -20, z: -50 },
    });
    expect(wreckMove.ok).toBe(false);
    if (!wreckMove.ok) expect(wreckMove.code).toBe('unreachable_destination');
  });

  it('allows a living Unit sharing a footprint with a newly Destroyed wreck to Scoot clear without being Pinned, while blocking destinations inside the wreck (#128)', () => {
    const engine = createScootFixture({
      units: [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: -20, z: -50, hp: 100 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: 30, z: -50, hp: 70 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 30, z: 70, hp: 100 },
        // Destroyed wreck directly overlapping north-howitzer (e.g. hidden enemy killed while overlapped)
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: -20, z: -50, hp: 0 },
      ],
    });

    const view = engine.getFactionView('north');
    const howitzer = view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    expect(howitzer.isPinned).toBe(false);

    const field = computeScootField(view, 'north-howitzer');
    expect(field.isPinned).toBe(false);

    // Destination still within 5 m of the wreck is invalid in both preview and engine
    const insideWreck = { x: -18, z: -50 };
    expect(sampleScootPath(field, insideWreck).valid).toBe(false);
    const insideMove = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: insideWreck,
    });
    expect(insideMove.ok).toBe(false);
    if (!insideMove.ok) expect(insideMove.code).toBe('unreachable_destination');

    // Destination >= 5 m away from the wreck is valid in both preview and engine
    const clearDest = { x: -10, z: -50 };
    const clearPreview = sampleScootPath(field, clearDest);
    expect(clearPreview.valid).toBe(true);
    const clearMove = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: clearDest,
    });
    expect(clearMove.ok).toBe(true);
    if (!clearMove.ok) return;

    // Once clear of the wreck, moving back onto the wreck is blocked
    const backOntoWreck = engine.dispatch('north', {
      type: 'move',
      unitId: 'north-howitzer',
      destination: { x: -20, z: -50 },
    });
    expect(backOntoWreck.ok).toBe(false);
    if (!backOntoWreck.ok) expect(backOntoWreck.code).toBe('unreachable_destination');
  });

  it('resolves firing cleanly without error when a living Unit overlaps a hidden living opposing Unit (< 5 m) (#128)', () => {
    const engine = createScootFixture({
      units: [
        { id: 'north-howitzer', side: 'north', unitClass: 'howitzer', x: 0, z: 0, hp: 100 },
        { id: 'north-mlrs', side: 'north', unitClass: 'mlrs', x: -40, z: -50, hp: 70 },
        { id: 'south-howitzer', side: 'south', unitClass: 'howitzer', x: 1, z: 0, hp: 100 },
        { id: 'south-mlrs', side: 'south', unitClass: 'mlrs', x: 40, z: 60, hp: 70 },
      ],
    });

    const fireRes = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 50 },
    });
    expect(fireRes.ok).toBe(true);
    if (!fireRes.ok) return;
    expect(Number.isFinite(fireRes.timeline.durationSec)).toBe(true);

    // End turn so opposing incoming timeline is finalized and verified free of NaNs
    expect(engine.dispatch('north', { type: 'end_turn' }).ok).toBe(true);
    const incoming = engine.getIncomingTimeline('south');
    expect(incoming).not.toBeNull();
    expect(Number.isFinite(incoming!.durationSec)).toBe(true);
  });
});
