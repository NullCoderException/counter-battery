import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { describe, expect, it } from 'vitest';
import type { ActiveProjectileFrame } from '../../src/render/timeline-player';
import type { MaskedProjectileLaunchedEvent } from '../../src/contracts/sim';
import { createProjectileVisual } from '../../src/render/projectile-mesh';
import { createFadingTrail, createThickLine } from '../../src/render/thick-line';
import { createTimelinePlayer } from '../../src/render/timeline-player';
import { createTrajectoryOverlay } from '../../src/render/trajectory-overlay';
import { createAiCommander, createMatch, previewAim, solveAimForTarget } from '../../src/sim';

const instanceCount = (line: Line2): number => line.geometry.instanceCount;

describe('Thick aim arc and projectile trails (issue #61, pure geometry, zero WebGL)', () => {
  it('draws the aim arc as a Line2 wider than 1px while the ghost arc stays a thin dashed line', () => {
    const engine = createMatch({ seed: 34 });
    const view = engine.getFactionView('north');
    const preview = previewAim(view, view.friendlyUnits[0]!.id, {
      azimuthDeg: 180,
      elevationDeg: 45,
      powerPct: 45,
    });
    const overlay = createTrajectoryOverlay();
    overlay.update({ preview, showPreview: true, showGhostArc: true, ghostArcPoints: preview.points });

    expect(overlay.arcLine).toBeInstanceOf(Line2);
    expect(overlay.arcLine.material).toBeInstanceOf(LineMaterial);
    expect(overlay.arcLine.material.linewidth).toBeGreaterThanOrEqual(2.5);
    expect(overlay.arcLine.material.worldUnits).toBe(false);
    expect(overlay.arcLine.visible).toBe(true);
    expect(instanceCount(overlay.arcLine)).toBe(preview.points.length - 1);
    expect(overlay.ghostLine.visible).toBe(true);

    overlay.update({ preview: null, showPreview: false, showGhostArc: false, ghostArcPoints: null });
    expect(overlay.arcLine.visible).toBe(false);
    overlay.dispose();
  });

  it('reuses one instanced buffer across updates and grows only when capacity is exceeded', () => {
    const thick = createThickLine({ name: 't', maxPoints: 4, widthPx: 3 });
    const buffer = () => thick.line.geometry.getAttribute('instanceStart');
    const first = buffer();
    let disposeEvents = 0;
    thick.line.geometry.addEventListener('dispose', () => {
      disposeEvents += 1;
    });

    thick.setPoints([0, 0, 0, 1, 0, 0, 1, 1, 0], 3);
    expect(instanceCount(thick.line)).toBe(2);
    thick.setPoints([0, 0, 0, 1, 0, 0, 1, 1, 0, 2, 1, 0], 4);
    expect(buffer()).toBe(first);
    expect(disposeEvents).toBe(0);
    // Segment 2 runs from point 2 to point 3.
    const arr = (first as unknown as { data: { array: Float32Array } }).data.array;
    expect(Array.from(arr.slice(12, 18))).toEqual([1, 1, 0, 2, 1, 0]);

    thick.setPoints(new Float32Array(9 * 3), 9);
    expect(disposeEvents).toBe(1);
    expect(buffer()).not.toBe(first);
    expect(thick.capacity()).toBeGreaterThanOrEqual(9);

    thick.setPoints([0, 0, 0], 1);
    expect(instanceCount(thick.line)).toBe(0);
    thick.dispose();
  });

  it('gives the Howitzer shell a short tracer and the MLRS rocket a longer thick trail', () => {
    const shell = createProjectileVisual('howitzer_shell_155mm');
    const rocket = createProjectileVisual('mlrs_rocket');
    const shellTrail = shell.trailObject as Line2;
    const rocketTrail = rocket.trailObject as Line2;
    expect(shellTrail).toBeInstanceOf(Line2);
    expect(rocketTrail).toBeInstanceOf(Line2);
    expect(shellTrail.material.linewidth).toBeGreaterThan(1);
    expect(rocketTrail.material.linewidth).toBeGreaterThan(1);

    const vel = { x: 0, y: 0, z: 30 };
    for (let i = 0; i < 200; i += 1) {
      shell.setPose({ x: 0, y: 20, z: i }, vel);
      rocket.setPose({ x: 5, y: 20, z: i }, vel);
    }
    // The tracer is capped at 14 m whatever the step size; the rocket trail keeps 96 points.
    const tracerLength = (trail: Line2): number => {
      const a = trail.geometry.getAttribute('instanceStart');
      const b = trail.geometry.getAttribute('instanceEnd');
      let len = 0;
      for (let s = 0; s < instanceCount(trail); s += 1) len += Math.abs(b.getZ(s) - a.getZ(s));
      return len;
    };
    expect(tracerLength(shellTrail)).toBeCloseTo(14, 3);
    expect(instanceCount(rocketTrail)).toBe(95);
    // Slow frames (6 m steps) must not stretch the tracer.
    for (let i = 0; i < 20; i += 1) shell.setPose({ x: 0, y: 20, z: 200 + i * 6 }, vel);
    expect(tracerLength(shellTrail)).toBeCloseTo(14, 3);
    expect(shellTrail.geometry.getAttribute('instanceEnd').getZ(instanceCount(shellTrail) - 1)).toBe(314);
    expect(shellTrail.visible).toBe(true);

    // After the projectile is gone the trail fades out and hides.
    for (let i = 0; i < 120; i += 1) {
      shell.fadeTrail(1 / 60);
      rocket.fadeTrail(1 / 60);
    }
    expect(shellTrail.visible).toBe(false);
    expect(rocketTrail.visible).toBe(false);

    shell.resetTrail();
    expect(instanceCount(shellTrail)).toBe(0);
    shell.dispose();
    rocket.dispose();
  });

  it('keeps the trail head at the projectile and drops the oldest points first', () => {
    const trail = createFadingTrail({
      name: 'trail',
      maxPoints: 3,
      minSpacingMeters: 0.5,
      widthPx: 2,
      headColor: [1, 1, 1],
      tailColor: [0, 0, 0],
      tailIntensity: 1,
      baseOpacity: 1,
      fadeRatePerSec: 1,
      renderOrder: 1,
    });
    for (let x = 0; x < 5; x += 1) trail.push({ x, y: 0, z: 0 });
    trail.push({ x: 4.1, y: 0, z: 0 }); // closer than minSpacing: ignored
    expect(trail.pointCount()).toBe(3);
    const start = trail.object.geometry.getAttribute('instanceStart');
    const end = trail.object.geometry.getAttribute('instanceEnd');
    expect([start.getX(0), end.getX(0), end.getX(1)]).toEqual([2, 3, 4]);
    // Colours run tail (dark) to head (bright).
    const colorEnd = trail.object.geometry.getAttribute('instanceColorEnd');
    expect(trail.object.geometry.getAttribute('instanceColorStart').getX(0)).toBe(0);
    expect(colorEnd.getX(1)).toBe(1);
    trail.dispose();
  });

  it('ADR-0001: a masked incoming projectile has no trail geometry before visibleFromTimeSec', () => {
    let checked = 0;
    for (const seed of [4001, 4002, 4003]) {
      const engine = createMatch({ seed });
      const southAi = createAiCommander({ side: 'south', seed, difficulty: 'standard' });
      const pView = engine.getFactionView('north');
      const dz = pView.intel.deploymentZone!;
      const howitzer = pView.friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
      const solved = solveAimForTarget(pView, howitzer.id, { x: dz.center.x, y: 12, z: dz.center.z }, 45);
      engine.dispatch('north', {
        type: 'fire',
        unitId: howitzer.id,
        aim: { azimuthDeg: solved.azimuthDeg, elevationDeg: 45, powerPct: solved.powerPct },
      });
      engine.dispatch('north', { type: 'end_turn' });
      southAi.playTurn(engine);
      const timeline = engine.getIncomingTimeline('north')!;
      const masked = timeline.events.filter(
        (e): e is MaskedProjectileLaunchedEvent =>
          e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
      );
      if (masked.length === 0) continue;
      checked += 1;
      const visibleFrom = new Map(masked.map((m) => [m.projectileId, m]));

      // Mirror the renderer: a visual (and its trail) exists only once a frame names it.
      const visuals = new Map<string, ReturnType<typeof createProjectileVisual>>();
      let elapsed = 0;
      const onProjectilesFrame = (frames: readonly ActiveProjectileFrame[]): void => {
        for (const frame of frames) {
          const source = visibleFrom.get(frame.projectileId)!;
          expect(elapsed).toBeGreaterThanOrEqual(source.visibleFromTimeSec - 1e-9);
          let visual = visuals.get(frame.projectileId);
          if (!visual) {
            visual = createProjectileVisual(frame.ordnanceType);
            visuals.set(frame.projectileId, visual);
          }
          visual.setPose(frame.position, frame.velocity);
        }
      };
      const player = createTimelinePlayer({
        onShellPose: () => {},
        onShellVisibility: () => {},
        onApplyCraterPatch: () => {},
        onImpactEffect: () => {},
        onProjectilesFrame,
      });
      void player.play(timeline, () => {});
      const firstVisible = Math.min(...masked.map((m) => m.visibleFromTimeSec));
      const dt = 0.02;
      while (player.isPlaying() && elapsed + dt < firstVisible) {
        elapsed += dt;
        player.tick(dt);
        expect(visuals.size).toBe(0);
      }
      for (let i = 0; i < 5000 && player.isPlaying(); i += 1) {
        elapsed += dt;
        player.tick(dt);
      }
      expect(visuals.size).toBe(masked.length);

      // Every trail point lies on the masked terminal segment: at or below the entry height
      // band, never back toward the hidden launch point.
      for (const [id, visual] of visuals) {
        const source = visibleFrom.get(id)!;
        const trail = visual.trailObject as Line2;
        const startAttr = trail.geometry.getAttribute('instanceStart');
        const segments = instanceCount(trail);
        expect(segments).toBeGreaterThan(0);
        const entry = source.entryPosition;
        const impactSpan = source.impactTimeSec - source.visibleFromTimeSec;
        const maxTravel =
          Math.hypot(source.entryVelocity.x, source.entryVelocity.y, source.entryVelocity.z) *
            impactSpan *
            2 +
          5;
        for (let s = 0; s < segments; s += 1) {
          const d = Math.hypot(
            startAttr.getX(s) - entry.x,
            startAttr.getY(s) - entry.y,
            startAttr.getZ(s) - entry.z,
          );
          expect(d).toBeLessThanOrEqual(maxTravel);
          expect(startAttr.getY(s)).toBeLessThanOrEqual(entry.y + 1e-3); // float32 buffer
        }
        visual.dispose();
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});
