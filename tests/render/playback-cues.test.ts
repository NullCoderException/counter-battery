import { describe, expect, it } from 'vitest';
import type { PlaybackCue } from '../../src/contracts/client';
import type {
  MaskedProjectileLaunchedEvent,
  MatchEngine,
  ResolutionTimeline,
} from '../../src/contracts/sim';
import { createTimelinePlayer } from '../../src/render/timeline-player';
import { createAiCommander, createMatch, solveAimForTarget } from '../../src/sim';

interface TimedCue {
  readonly atSec: number;
  readonly cue: PlaybackCue;
}

/** Steps a timeline at a fixed 20 ms and records every cue with the playback time it fired at. */
function recordCues(timeline: ResolutionTimeline): TimedCue[] {
  const player = createTimelinePlayer({
    onShellPose: () => {},
    onShellVisibility: () => {},
    onApplyCraterPatch: () => {},
    onImpactEffect: () => {},
  });
  const cues: TimedCue[] = [];
  let elapsed = 0;
  void player.play(timeline, (cue) => cues.push({ atSec: elapsed, cue }));
  const dt = 0.02;
  for (let i = 0; i < 5000 && player.isPlaying(); i += 1) {
    elapsed += dt;
    player.tick(dt);
  }
  expect(player.isPlaying()).toBe(false);
  return cues;
}

function firePlayer(
  engine: MatchEngine,
  unitId: string,
  aim = { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
): ResolutionTimeline {
  const res = engine.dispatch('north', { type: 'fire', unitId, aim });
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error(res.message);
  return res.timeline;
}

describe('Playback cues for audio and effects (issue #77, ADR-0004)', () => {
  it('emits both launches, then both impacts, for a friendly Howitzer Fire Action, in playback order', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const howitzer = engine
      .getFactionView('north')
      .friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
    const timeline = firePlayer(engine, howitzer.id);
    const cues = recordCues(timeline);

    const sequence = cues
      .map((c) => c.cue.type)
      .filter((t) => t === 'projectile_launched' || t === 'projectile_impacted');
    expect(sequence).toEqual([
      'projectile_launched',
      'projectile_launched',
      'projectile_impacted',
      'projectile_impacted',
    ]);

    const launch = cues.find((c) => c.cue.type === 'projectile_launched')!.cue;
    const impact = cues.find((c) => c.cue.type === 'projectile_impacted')!.cue;
    if (launch.type !== 'projectile_launched' || impact.type !== 'projectile_impacted') return;
    expect(launch.unitId).toBe(howitzer.id);
    expect(launch.unitClass).toBe('howitzer');
    expect(launch.ordnanceType).toBe('howitzer_shell_155mm');
    expect(launch.position.x).toBeCloseTo(howitzer.position.x, 3);
    expect(launch.position.z).toBeCloseTo(howitzer.position.z, 3);
    expect(impact.projectileId).toBe(launch.projectileId);
    expect(impact.ordnanceType).toBe('howitzer_shell_155mm');
    expect(impact.shooterSide).toBe('north');
    expect(impact.timeSec).toBeGreaterThan(launch.timeSec);
    // No cue may claim anything about an incoming projectile on the player's own shot.
    expect(cues.some((c) => c.cue.type === 'projectile_visible')).toBe(false);
    expect(cues.some((c) => c.cue.type === 'incoming_visible')).toBe(false);
  });

  it('emits one launch cue and one impact cue per rocket for a friendly MLRS Salvo', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const mlrs = engine.getFactionView('north').friendlyUnits.find((u) => u.unitClass === 'mlrs')!;
    const timeline = firePlayer(engine, mlrs.id);
    const rockets = timeline.events.filter(
      (e) => e.type === 'projectile_launched' && e.visibility === 'visible',
    );
    expect(rockets.length).toBeGreaterThan(1);

    const cues = recordCues(timeline);
    const launches = cues.filter((c) => c.cue.type === 'projectile_launched');
    const impacts = cues.filter((c) => c.cue.type === 'projectile_impacted');
    expect(launches).toHaveLength(rockets.length);
    expect(new Set(launches.map((c) => 'projectileId' in c.cue && c.cue.projectileId)).size).toBe(
      rockets.length,
    );
    for (const c of launches) {
      if (c.cue.type !== 'projectile_launched') continue;
      expect(c.cue.unitClass).toBe('mlrs');
      expect(c.cue.ordnanceType).toBe('mlrs_rocket');
    }
    // Ripple fire: launch cues are staggered and ordered by their launch time.
    const launchTimes = launches.map((c) => c.cue.timeSec);
    expect([...launchTimes].sort((a, b) => a - b)).toEqual(launchTimes);
    expect(new Set(launchTimes).size).toBe(rockets.length);

    const inBoundsImpacts = timeline.events.filter(
      (e) => e.type === 'projectile_impacted' && !e.outOfBounds,
    );
    expect(impacts).toHaveLength(inBoundsImpacts.length);
    // The first rocket leaves before the first one lands.
    expect(launches[0]!.atSec).toBeLessThan(impacts[0]!.atSec);
  });

  it('stamps impact cues with the camera distance when the renderer supplies a camera (issue #60)', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const howitzer = engine
      .getFactionView('north')
      .friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
    const timeline = firePlayer(engine, howitzer.id);

    // Without a camera hook (test doubles) the field is simply absent.
    const plain = recordCues(timeline).find((c) => c.cue.type === 'projectile_impacted')!.cue;
    expect('cameraDistanceMeters' in plain).toBe(false);

    const camera = { x: 10, y: 80, z: -40 };
    const player = createTimelinePlayer({
      onShellPose: () => {},
      onShellVisibility: () => {},
      onApplyCraterPatch: () => {},
      onImpactEffect: () => {},
      getCameraPosition: () => camera,
    });
    const cues: PlaybackCue[] = [];
    void player.play(timeline, (cue) => cues.push(cue));
    for (let i = 0; i < 5000 && player.isPlaying(); i += 1) player.tick(0.02);
    const impact = cues.find((c) => c.type === 'projectile_impacted')!;
    if (impact.type !== 'projectile_impacted') throw new Error('unreachable');
    expect(impact.cameraDistanceMeters).toBeCloseTo(
      Math.hypot(
        camera.x - impact.position.x,
        camera.y - impact.position.y,
        camera.z - impact.position.z,
      ),
      6,
    );
  });

  it('LEAK RULE: a masked incoming timeline emits no launch cue and no cue before visibleFromTimeSec', () => {
    let checkedTimelines = 0;
    for (const seed of [4001, 4002, 4003]) {
      const engine = createMatch({ seed });
      const southAi = createAiCommander({ side: 'south', seed, difficulty: 'standard' });
      // Hand the AI a turn: fire once (so it has an Origin Zone to answer), then end the turn.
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
      checkedTimelines += 1;
      // The sim never sends the AI's launch as a visible event...
      expect(
        timeline.events.some((e) => e.type === 'projectile_launched' && e.visibility === 'visible'),
      ).toBe(false);

      const cues = recordCues(timeline);
      // ...and playback emits no launch cue at all for the hidden launch, nor any Scoot cue.
      expect(cues.some((c) => c.cue.type === 'projectile_launched')).toBe(false);
      expect(cues.some((c) => c.cue.type === 'unit_scoot_started')).toBe(false);
      expect(cues.some((c) => c.cue.type === 'unit_scoot_ended')).toBe(false);

      const firstVisibleSec = Math.min(...masked.map((m) => m.visibleFromTimeSec));
      expect(firstVisibleSec).toBeGreaterThan(0);
      expect(cues.length).toBeGreaterThan(0);
      for (const c of cues) {
        expect(c.atSec).toBeGreaterThanOrEqual(firstVisibleSec);
        // Scheduled time: equal up to float noise (the Origin Zone plots at the same instant).
        expect(c.cue.timeSec).toBeGreaterThanOrEqual(firstVisibleSec - 1e-9);
      }

      // One per-projectile visibility cue, each no earlier than its own masked window, carrying
      // only the masked entry position.
      const visible = cues.filter((c) => c.cue.type === 'projectile_visible');
      expect(visible).toHaveLength(masked.length);
      for (const c of visible) {
        if (c.cue.type !== 'projectile_visible') continue;
        const source = masked.find((m) => m.projectileId === (c.cue as { projectileId: string }).projectileId)!;
        expect(c.atSec).toBeGreaterThanOrEqual(source.visibleFromTimeSec);
        expect(c.cue.position).toEqual(source.entryPosition);
        // Issue #82 adds the visible window's own length (both ends are in the masked event the
        // player already has) and nothing about the hidden part of the flight.
        expect(c.cue.visibleWindowSec).toBe(source.impactTimeSec - source.visibleFromTimeSec);
        expect(Object.keys(c.cue).sort()).toEqual(
          ['ordnanceType', 'position', 'projectileId', 'timeSec', 'type', 'unitClass', 'visibleWindowSec'].sort(),
        );
      }
    }
    expect(checkedTimelines).toBeGreaterThan(0);
  });

  it('emits Scoot start and end cues for a friendly move', () => {
    const engine = createMatch({ seed: 32, flatTerrain: true });
    const unit = engine.getFactionView('north').friendlyUnits[0]!;
    const res = engine.dispatch('north', {
      type: 'move',
      unitId: unit.id,
      destination: { x: unit.position.x + 8, z: unit.position.z },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const cues = recordCues(res.timeline);
    const types = cues.map((c) => c.cue.type);
    expect(types).toEqual(['unit_scoot_started', 'unit_scoot_ended']);
    const [start, end] = cues;
    if (start!.cue.type !== 'unit_scoot_started' || end!.cue.type !== 'unit_scoot_ended') return;
    expect(start!.cue.unitId).toBe(unit.id);
    expect(start!.cue.position.x).toBeCloseTo(unit.position.x, 3);
    expect(end!.cue.position.x).toBeCloseTo(unit.position.x + 8, 0);
    expect(end!.atSec).toBeGreaterThan(start!.atSec);
  });
});
