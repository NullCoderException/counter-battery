import { Line2 } from 'three/addons/lines/Line2.js';
import { describe, expect, it } from 'vitest';
import type { FriendlyUnitView, ResolutionTimeline, Vec3 } from '../../src/contracts/sim';
import { createParticlePool, type ParticlePoolHandle } from '../../src/render/particle-pool';
import { createTimelinePlayer } from '../../src/render/timeline-player';
import { createTrajectoryOverlay } from '../../src/render/trajectory-overlay';
import {
  DAMAGE_SMOKE_HP_FRACTION,
  createUnitLifeEffects,
  isDamageSmoking,
} from '../../src/render/unit-life-effects';
import { TURRET_SLEW_SEC, createUnitMesh } from '../../src/render/unit-mesh';
import { createAiCommander, createMatch, previewAim } from '../../src/sim';

const DEG = Math.PI / 180;
const FRAME = 1 / 60;

function playerUnit(): FriendlyUnitView {
  return createMatch({ seed: 32, flatTerrain: true }).getFactionView('north').friendlyUnits[0]!;
}

/** Plays a timeline at 60 fps with scoot dust wired the way the renderer wires it. */
function playWithScootDust(timeline: ResolutionTimeline): {
  pool: ParticlePoolHandle;
  peakActive: number;
  posedUnitIds: Set<string>;
} {
  const pool = createParticlePool(256);
  const effects = createUnitLifeEffects(pool);
  const posedUnitIds = new Set<string>();
  const player = createTimelinePlayer({
    onShellPose: () => {},
    onShellVisibility: () => {},
    onApplyCraterPatch: () => {},
    onImpactEffect: () => {},
    onUnitMovePose: (unitId) => posedUnitIds.add(unitId),
    onFriendlyScootProgress: (unitId, position, headingRad) =>
      effects.scootProgress(unitId, position, headingRad),
  });
  let peakActive = 0;
  void player.play(timeline, () => {});
  for (let i = 0; i < 5000 && player.isPlaying(); i += 1) {
    player.tick(FRAME);
    pool.tick(FRAME);
    peakActive = Math.max(peakActive, pool.activeCount());
  }
  expect(player.isPlaying()).toBe(false);
  return { pool, peakActive, posedUnitIds };
}

function friendlyScootTimeline(): ResolutionTimeline {
  const engine = createMatch({ seed: 32, flatTerrain: true });
  const unit = engine.getFactionView('north').friendlyUnits[0]!;
  const res = engine.dispatch('north', {
    type: 'move',
    unitId: unit.id,
    destination: { x: unit.position.x + 12, z: unit.position.z },
  });
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.message);
  return res.timeline;
}

describe('Turret slew (issue #84)', () => {
  it('snaps by default, exactly as before the slew existed', () => {
    const unit = playerUnit();
    const mesh = createUnitMesh(unit.id, unit.unitClass);
    mesh.update(unit, { azimuthDeg: 90, elevationDeg: 30, powerPct: 50 }, true);
    mesh.update(unit, { azimuthDeg: 200, elevationDeg: 60, powerPct: 50 }, true);
    expect(mesh.turretPivot.rotation.y).toBeCloseTo(-200 * DEG, 6);
    expect(mesh.weaponPivot.rotation.x).toBeCloseTo(60 * DEG, 6);
    mesh.dispose();
  });

  it('eases to the drafted aim and arrives within 150 ms of the last aim change', () => {
    expect(TURRET_SLEW_SEC).toBeLessThanOrEqual(0.15);
    const unit = playerUnit();
    const mesh = createUnitMesh(unit.id, unit.unitClass);
    mesh.setTurretSlewSec(TURRET_SLEW_SEC);

    // The very first pose has nothing to slew from.
    mesh.update(unit, { azimuthDeg: 90, elevationDeg: 30, powerPct: 50 }, true);
    expect(mesh.turretPivot.rotation.y).toBeCloseTo(-90 * DEG, 6);

    mesh.update(unit, { azimuthDeg: 130, elevationDeg: 60, powerPct: 50 }, true);
    expect(mesh.turretPivot.rotation.y).toBeCloseTo(-90 * DEG, 6);

    let previousYaw = mesh.turretPivot.rotation.y;
    let previousPitch = mesh.weaponPivot.rotation.x;
    mesh.tick(FRAME);
    expect(mesh.turretPivot.rotation.y).toBeLessThan(previousYaw);
    expect(mesh.turretPivot.rotation.y).toBeGreaterThan(-130 * DEG);
    for (let elapsed = FRAME; elapsed < TURRET_SLEW_SEC; elapsed += FRAME) {
      previousYaw = mesh.turretPivot.rotation.y;
      previousPitch = mesh.weaponPivot.rotation.x;
      mesh.tick(FRAME);
      expect(mesh.turretPivot.rotation.y).toBeLessThanOrEqual(previousYaw);
      expect(mesh.weaponPivot.rotation.x).toBeGreaterThanOrEqual(previousPitch);
    }
    expect(mesh.turretPivot.rotation.y).toBeCloseTo(-130 * DEG, 6);
    expect(mesh.weaponPivot.rotation.x).toBeCloseTo(60 * DEG, 6);
    mesh.dispose();
  });

  it('turns the short way across North', () => {
    const unit = playerUnit();
    const mesh = createUnitMesh(unit.id, unit.unitClass);
    mesh.setTurretSlewSec(TURRET_SLEW_SEC);
    mesh.update(unit, { azimuthDeg: 350, elevationDeg: 45, powerPct: 50 }, true);
    mesh.update(unit, { azimuthDeg: 10, elevationDeg: 45, powerPct: 50 }, true);
    mesh.tick(FRAME * 3);
    const azimuthDeg = -mesh.turretPivot.rotation.y / DEG;
    expect(azimuthDeg).toBeGreaterThan(350);
    expect(azimuthDeg).toBeLessThan(370);
    mesh.tick(TURRET_SLEW_SEC);
    expect(Math.cos(mesh.turretPivot.rotation.y)).toBeCloseTo(Math.cos(-10 * DEG), 6);
    expect(Math.sin(mesh.turretPivot.rotation.y)).toBeCloseTo(Math.sin(-10 * DEG), 6);
    mesh.dispose();
  });

  it('snaps when the slew is switched off mid-turn (reduced motion)', () => {
    const unit = playerUnit();
    const mesh = createUnitMesh(unit.id, unit.unitClass);
    mesh.setTurretSlewSec(TURRET_SLEW_SEC);
    mesh.update(unit, { azimuthDeg: 90, elevationDeg: 30, powerPct: 50 }, true);
    mesh.update(unit, { azimuthDeg: 180, elevationDeg: 70, powerPct: 50 }, true);
    mesh.tick(FRAME);
    mesh.setTurretSlewSec(0);
    expect(mesh.turretPivot.rotation.y).toBeCloseTo(-180 * DEG, 6);
    expect(mesh.weaponPivot.rotation.x).toBeCloseTo(70 * DEG, 6);

    mesh.update(unit, { azimuthDeg: 45, elevationDeg: 20, powerPct: 50 }, true);
    expect(mesh.turretPivot.rotation.y).toBeCloseTo(-45 * DEG, 6);
    mesh.dispose();
  });

  it('never delays the preview arc: the arc shows the new aim while the turret is still turning', () => {
    const engine = createMatch({ seed: 34 });
    const view = engine.getFactionView('north');
    const unit = view.friendlyUnits[0]!;
    const mesh = createUnitMesh(unit.id, unit.unitClass);
    mesh.setTurretSlewSec(TURRET_SLEW_SEC);
    const overlay = createTrajectoryOverlay();
    const arcEnd = (): Vec3 => {
      const line: Line2 = overlay.arcLine;
      const attr = line.geometry.getAttribute('instanceEnd');
      const last = line.geometry.instanceCount - 1;
      return { x: attr.getX(last), y: attr.getY(last), z: attr.getZ(last) };
    };

    // One renderer sync: the mesh and the arc are both handed the same drafted aim.
    const sync = (azimuthDeg: number): Vec3 => {
      const aim = { azimuthDeg, elevationDeg: 45, powerPct: 45 };
      const preview = previewAim(view, unit.id, aim);
      mesh.update(unit, aim, true);
      overlay.update({ preview, showPreview: true, showGhostArc: false, ghostArcPoints: null });
      return preview.points[preview.points.length - 1]!;
    };

    sync(180);
    const expectedEnd = sync(150);
    // No frame has ticked yet: the turret has not moved, the arc already has.
    expect(mesh.turretPivot.rotation.y).toBeCloseTo(-180 * DEG, 6);
    expect(arcEnd().x).toBeCloseTo(expectedEnd.x, 3);
    expect(arcEnd().z).toBeCloseTo(expectedEnd.z, 3);
    overlay.dispose();
    mesh.dispose();
  });
});

describe('Scoot dust (issue #84, ADR-0001)', () => {
  it('puffs dust while a friendly Unit scoots and stops when it stops', () => {
    const { pool, peakActive } = playWithScootDust(friendlyScootTimeline());
    expect(peakActive).toBeGreaterThan(3);
    for (let i = 0; i < 180; i += 1) pool.tick(FRAME);
    expect(pool.activeCount()).toBe(0);
  });

  it('emits no dust for an AI scoot', () => {
    // The sim never sends the player an opposing `unit_moved` event. This forges one to prove
    // the client would still stay silent: same move, relabelled as the AI's.
    const friendly = friendlyScootTimeline();
    const forged: ResolutionTimeline = {
      ...friendly,
      events: friendly.events.map((event) =>
        event.type === 'unit_moved' ? { ...event, side: 'south', unitId: 'south-howitzer' } : event,
      ),
    };
    expect(forged.events.some((e) => e.type === 'unit_moved' && e.side === 'south')).toBe(true);

    const { peakActive, posedUnitIds } = playWithScootDust(forged);
    expect(posedUnitIds.has('south-howitzer')).toBe(true);
    expect(peakActive).toBe(0);
  });

  it('emits no dust for real AI turns, where enemy Scoots stay hidden', () => {
    const engine = createMatch({ seed: 32 });
    const southAi = createAiCommander({ side: 'south', seed: 32 });
    let aiTurns = 0;
    for (let turn = 0; turn < 8 && engine.isMatchOver() === null; turn += 1) {
      const end = engine.dispatch('north', { type: 'end_turn' });
      expect(end.ok).toBe(true);
      southAi.playTurn(engine);
      const timeline = engine.getIncomingTimeline('north')!;
      // The player-projected AI timeline carries no enemy move at all (ADR-0001).
      expect(timeline.events.some((e) => e.type === 'unit_moved')).toBe(false);
      expect(playWithScootDust(timeline).peakActive).toBe(0);
      aiTurns += 1;
    }
    expect(aiTurns).toBeGreaterThan(0);
    // The AI did scoot during those turns; the player's client just never hears of it.
    const start = createMatch({ seed: 32 }).getFactionView('south').friendlyUnits;
    const moved = engine
      .getFactionView('south')
      .friendlyUnits.some((u, i) => u.position.x !== start[i]!.position.x || u.position.z !== start[i]!.position.z);
    expect(moved).toBe(true);
  });

  it('treats a teleport between turns as a jump, not as driving', () => {
    const pool = createParticlePool(64);
    const effects = createUnitLifeEffects(pool);
    effects.scootProgress('u', { x: 0, y: 0, z: 0 }, 0);
    effects.scootProgress('u', { x: 60, y: 0, z: 0 }, 0);
    expect(pool.activeCount()).toBe(0);
    effects.reset();
    effects.scootProgress('u', { x: 0, y: 0, z: 0 }, 0);
    expect(pool.activeCount()).toBe(0);
  });
});

describe('Damage smoke (issue #84)', () => {
  it('smokes only living friendly Units below half HP', () => {
    expect(DAMAGE_SMOKE_HP_FRACTION).toBe(0.5);
    expect(isDamageSmoking({ hp: 49, maxHp: 100, destroyed: false })).toBe(true);
    expect(isDamageSmoking({ hp: 50, maxHp: 100, destroyed: false })).toBe(false);
    expect(isDamageSmoking({ hp: 100, maxHp: 100, destroyed: false })).toBe(false);
    expect(isDamageSmoking({ hp: 0, maxHp: 100, destroyed: true })).toBe(false);
  });

  it('keeps a thin, bounded wisp going and thins it further on low effects quality', () => {
    const steadyCount = (quality: 'high' | 'low'): number => {
      const pool = createParticlePool(256);
      const effects = createUnitLifeEffects(pool);
      effects.setQuality(quality);
      for (let i = 0; i < 600; i += 1) {
        effects.smokeTick('u', { x: 0, y: 0, z: 0 }, FRAME);
        pool.tick(FRAME);
      }
      return pool.activeCount();
    };
    const high = steadyCount('high');
    const low = steadyCount('low');
    expect(high).toBeGreaterThan(3);
    expect(high).toBeLessThan(16);
    expect(low).toBeGreaterThan(0);
    expect(low).toBeLessThan(high);
  });

  it('does not burst after a long frame', () => {
    const pool = createParticlePool(64);
    const effects = createUnitLifeEffects(pool);
    effects.smokeTick('u', { x: 0, y: 0, z: 0 }, 30);
    expect(pool.activeCount()).toBe(1);
  });
});
