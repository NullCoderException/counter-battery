// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { ClientSettings, PlaybackCue } from '../../src/contracts/client';
import { DEFAULT_CLIENT_SETTINGS } from '../../src/contracts/client';
import {
  UNIT_PROFILES,
  type MaskedProjectileLaunchedEvent,
  type OrdnanceType,
  type ResolutionTimeline,
} from '../../src/contracts/sim';
import {
  AUDIO_VOICE_CAP,
  createAudioEngine,
  type ProceduralAudioEngine,
  type VoiceTraceEvent,
} from '../../src/audio';
import { createTimelinePlayer } from '../../src/render/timeline-player';
import { createAiCommander, createMatch, solveAimForTarget } from '../../src/sim';
import { FakeAudioContext, asAudioContext } from './fake-audio-context';

interface Rig {
  readonly engine: ProceduralAudioEngine;
  readonly fake: FakeAudioContext;
  readonly voices: VoiceTraceEvent[];
  contextsCreated: number;
}

const engines: ProceduralAudioEngine[] = [];

function createRig(): Rig {
  const fake = new FakeAudioContext();
  const voices: VoiceTraceEvent[] = [];
  const rig: Rig = {
    fake,
    voices,
    contextsCreated: 0,
    engine: createAudioEngine({
      createContext: () => {
        rig.contextsCreated += 1;
        return asAudioContext(fake);
      },
      random: () => 0.5,
      onVoice: (event) => voices.push(event),
    }),
  };
  engines.push(rig.engine);
  return rig;
}

function gesture(type = 'pointerdown'): void {
  window.dispatchEvent(new Event(type));
}

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

let cueSeq = 0;
function launch(ordnanceType: OrdnanceType): PlaybackCue {
  cueSeq += 1;
  return {
    type: 'projectile_launched',
    timeSec: 0,
    projectileId: `p-${cueSeq}`,
    unitId: 'north-unit',
    unitClass: ordnanceType === 'mlrs_rocket' ? 'mlrs' : 'howitzer',
    ordnanceType,
    position: { x: 0, y: 0, z: 0 },
  };
}
function impact(
  ordnanceType: OrdnanceType,
  cameraDistanceMeters?: number,
  shooterSide: 'north' | 'south' = 'north',
): PlaybackCue {
  cueSeq += 1;
  return {
    type: 'projectile_impacted',
    timeSec: 0,
    projectileId: `p-${cueSeq}`,
    shooterSide,
    ordnanceType,
    position: { x: 0, y: 0, z: 0 },
    ...(cameraDistanceMeters === undefined ? {} : { cameraDistanceMeters }),
  };
}

/**
 * Plays a timeline through the real timeline player at a fixed 20 ms step, keeping the fake
 * audio clock in step with the playback clock, and forwards every cue to the engine.
 */
function playThroughEngine(timeline: ResolutionTimeline, rig: Rig): PlaybackCue[] {
  const player = createTimelinePlayer({
    onShellPose: () => {},
    onShellVisibility: () => {},
    onApplyCraterPatch: () => {},
    onImpactEffect: () => {},
  });
  const cues: PlaybackCue[] = [];
  const startClock = rig.fake.currentTime;
  let elapsed = 0;
  let peakVoices = 0;
  void player.play(timeline, (cue) => {
    cues.push(cue);
    rig.engine.handleCue(cue);
    peakVoices = Math.max(peakVoices, rig.engine.activeVoiceCount);
    expect(rig.engine.activeVoiceCount).toBeLessThanOrEqual(AUDIO_VOICE_CAP);
  });
  const dt = 0.02;
  for (let i = 0; i < 5000 && player.isPlaying(); i += 1) {
    elapsed += dt;
    rig.fake.advanceTo(startClock + elapsed);
    player.tick(dt);
  }
  expect(player.isPlaying()).toBe(false);
  return cues;
}

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
  setHidden(false);
});

describe('Procedural audio engine (issue #60)', () => {
  it('creates one AudioContext on the first user gesture and routes master gain into a limiter', () => {
    const rig = createRig();
    rig.engine.applySettings(DEFAULT_CLIENT_SETTINGS);
    // No gesture yet: no context, and cues are silently dropped.
    rig.engine.handleCue(launch('howitzer_shell_155mm'));
    expect(rig.contextsCreated).toBe(0);
    expect(rig.voices).toHaveLength(0);

    gesture('keydown');
    gesture('pointerdown');
    expect(rig.contextsCreated).toBe(1);
    expect(rig.fake.state).toBe('running');
    expect(rig.fake.compressors).toHaveLength(1);
    expect(rig.fake.compressors[0]!.outputs.has(rig.fake.destination)).toBe(true);
    expect(rig.fake.master.outputs.has(rig.fake.compressors[0]!)).toBe(true);

    rig.engine.handleCue(launch('howitzer_shell_155mm'));
    expect(rig.voices.map((v) => v.kind)).toEqual(['howitzer_discharge']);
    // A thump (oscillator) under the noise crack, blast and tail.
    const kinds = rig.fake.sources.map((s) => s.kind);
    expect(kinds.filter((k) => k === 'oscillator')).toHaveLength(1);
    expect(kinds.filter((k) => k === 'buffer-source').length).toBeGreaterThanOrEqual(3);
    for (const source of rig.fake.sources) {
      expect(source.startTime).toBe(0);
      expect(source.stopTime).toBeGreaterThan(0);
    }
  });

  it('maps cues to sounds: discharge for a shell, ignition for a rocket, impact for an impact, silence for status cues', () => {
    const rig = createRig();
    gesture();
    rig.engine.handleCue(launch('howitzer_shell_155mm'));
    rig.engine.handleCue(launch('mlrs_rocket'));
    rig.engine.handleCue(impact('howitzer_shell_155mm', 100));
    // (The per-projectile `projectile_visible` cue is the incoming whistle: issue #82 tests.)
    rig.engine.handleCue({ type: 'incoming_visible', timeSec: 0, unitClass: 'howitzer' });
    rig.engine.handleCue({ type: 'turn_held_fire', timeSec: 0, durationSec: 1, side: 'south' });
    expect(rig.voices.map((v) => v.kind)).toEqual(['howitzer_discharge', 'mlrs_ignition', 'impact']);
  });

  it('gives Chaff its own launch pop and a quiet burst in place of an impact (issue #107)', () => {
    const rig = createRig();
    gesture();
    rig.engine.handleCue(launch('howitzer_chaff_155mm'));
    rig.engine.handleCue(impact('howitzer_chaff_155mm', 60));
    rig.engine.handleCue(impact('howitzer_chaff_155mm', 60, 'south'));
    rig.engine.handleCue(impact('howitzer_shell_155mm', 60));
    expect(rig.voices.map((v) => v.kind)).toEqual([
      'chaff_launch',
      'chaff_burst',
      'chaff_burst',
      'impact',
    ]);
    const [, own, enemy, shell] = rig.voices.map((v) => v.level);
    expect(enemy).toBe(own);
    expect(own!).toBeLessThan(shell!);
  });

  it('builds a rocket ignition from noise alone, with no drum-like tone (issue #108)', () => {
    const rig = createRig();
    gesture();
    rig.engine.handleCue(launch('mlrs_rocket'));
    expect(rig.fake.sources.length).toBeGreaterThan(0);
    expect(rig.fake.sources.every((s) => s.kind === 'buffer-source')).toBe(true);
  });

  it('scales impacts by ordnance type and camera distance only, never by who fired', () => {
    const rig = createRig();
    gesture();
    rig.engine.handleCue(impact('howitzer_shell_155mm', 60));
    rig.engine.handleCue(impact('howitzer_shell_155mm', 450));
    rig.engine.handleCue(impact('mlrs_rocket', 60));
    rig.engine.handleCue(impact('howitzer_shell_155mm', 60, 'south'));
    rig.engine.handleCue(impact('howitzer_shell_155mm'));
    const [shellNear, shellFar, rocketNear, enemyShellNear, noDistance] = rig.voices.map((v) => v.level);
    expect(shellNear!).toBeGreaterThan(shellFar!);
    expect(shellFar!).toBeGreaterThan(0);
    expect(shellNear!).toBeGreaterThan(rocketNear!);
    expect(enemyShellNear).toBe(shellNear);
    // A cue without a camera distance still sounds, at a middling level.
    expect(noDistance!).toBeGreaterThan(shellFar!);
    expect(noDistance!).toBeLessThan(shellNear!);
  });

  it('applies mute and volume to the master gain and starts no voices while muted', () => {
    const rig = createRig();
    const settings = (patch: Partial<ClientSettings>): ClientSettings => ({
      ...DEFAULT_CLIENT_SETTINGS,
      ...patch,
    });
    // Settings pushed before the context exists are honoured when it is created.
    rig.engine.applySettings(settings({ volume: 0.5 }));
    gesture();
    expect(rig.fake.master.gain.value).toBeCloseTo(0.25, 6);

    rig.engine.applySettings(settings({ volume: 1 }));
    expect(rig.fake.master.gain.events.at(-1)).toMatchObject({ method: 'setTargetAtTime', value: 1 });

    rig.engine.applySettings(settings({ muted: true }));
    expect(rig.fake.master.gain.events.at(-1)).toMatchObject({ method: 'setTargetAtTime', value: 0 });
    rig.engine.handleCue(launch('howitzer_shell_155mm'));
    expect(rig.voices).toHaveLength(0);
    expect(rig.fake.sources).toHaveLength(0);

    rig.engine.applySettings(settings({ muted: false, volume: 0.8 }));
    rig.engine.handleCue(launch('howitzer_shell_155mm'));
    expect(rig.voices).toHaveLength(1);
  });

  it('suspends while the tab is hidden, plays nothing then, and resumes when it is visible again', () => {
    const rig = createRig();
    gesture();
    setHidden(true);
    expect(rig.fake.state).toBe('suspended');
    rig.engine.handleCue(impact('howitzer_shell_155mm', 60));
    expect(rig.voices).toHaveLength(0);
    setHidden(false);
    expect(rig.fake.state).toBe('running');
    rig.engine.handleCue(impact('howitzer_shell_155mm', 60));
    expect(rig.voices).toHaveLength(1);
  });

  it('is a silent no-op where AudioContext is missing or refuses to start', () => {
    // jsdom has no AudioContext: the default factory finds nothing.
    expect((window as { AudioContext?: unknown }).AudioContext).toBeUndefined();
    const missing = createAudioEngine();
    engines.push(missing);
    const throwing = createAudioEngine({
      createContext: () => {
        throw new Error('NotSupportedError');
      },
    });
    engines.push(throwing);
    for (const engine of [missing, throwing]) {
      engine.applySettings(DEFAULT_CLIENT_SETTINGS);
      gesture();
      expect(() => {
        engine.handleCue(launch('mlrs_rocket'));
        engine.handleCue(impact('mlrs_rocket', 60));
      }).not.toThrow();
      expect(engine.activeVoiceCount).toBe(0);
      expect(() => engine.dispose()).not.toThrow();
    }
  });

  it('closes the context and stops listening for gestures on dispose', () => {
    const rig = createRig();
    gesture();
    rig.engine.dispose();
    expect(rig.fake.state).toBe('closed');
    rig.engine.handleCue(launch('howitzer_shell_155mm'));
    expect(rig.voices).toHaveLength(0);

    const late = createRig();
    late.engine.dispose();
    gesture();
    expect(late.contextsCreated).toBe(0);
  });

  it('caps voices under a fast-forward burst by cutting the oldest voice short', () => {
    const rig = createRig();
    gesture();
    for (let i = 0; i < AUDIO_VOICE_CAP * 3; i += 1) {
      rig.engine.handleCue(i % 2 === 0 ? launch('mlrs_rocket') : impact('mlrs_rocket', 120));
      expect(rig.engine.activeVoiceCount).toBeLessThanOrEqual(AUDIO_VOICE_CAP);
    }
    expect(rig.voices).toHaveLength(AUDIO_VOICE_CAP * 3);
    expect(rig.engine.activeVoiceCount).toBe(AUDIO_VOICE_CAP);
    // Once the stolen voices' short fades are over, only the capped set is still wired in.
    rig.fake.advanceTo(0.05);
    expect(rig.fake.connectedVoiceBuses).toHaveLength(AUDIO_VOICE_CAP);
    // And every voice frees its slot and its nodes when it ends.
    rig.fake.advanceTo(10);
    expect(rig.engine.activeVoiceCount).toBe(0);
    expect(rig.fake.connectedVoiceBuses).toHaveLength(0);
  });
});

describe('Audio driven by real playback timelines (issue #60 acceptance)', () => {
  it('a friendly Salvo produces one ignition per rocket and never exceeds the voice cap', () => {
    const rig = createRig();
    gesture();
    const engine = createMatch({ seed: 35, flatTerrain: true });
    const mlrs = engine.getFactionView('north').friendlyUnits.find((u) => u.unitClass === 'mlrs')!;
    const res = engine.dispatch('north', {
      type: 'fire',
      unitId: mlrs.id,
      aim: { azimuthDeg: 180, elevationDeg: 45, powerPct: 45 },
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const cues = playThroughEngine(res.timeline, rig);
    const rockets = UNIT_PROFILES.mlrs.salvoCount;
    expect(cues.filter((c) => c.type === 'projectile_launched')).toHaveLength(rockets);
    expect(rig.voices.filter((v) => v.kind === 'mlrs_ignition')).toHaveLength(rockets);
    expect(rig.voices.filter((v) => v.kind === 'howitzer_discharge')).toHaveLength(0);
    // Ignitions follow the playback clock: each one starts at its own launch time.
    const ignitionTimes = rig.voices.filter((v) => v.kind === 'mlrs_ignition').map((v) => v.startTimeSec);
    expect(new Set(ignitionTimes).size).toBe(rockets);
    // (playThroughEngine asserts the voice cap after every cue.)
    expect(rig.fake.connectedVoiceBuses.length).toBeLessThanOrEqual(AUDIO_VOICE_CAP);
  });

  it('a masked incoming timeline produces no sound before the visible window and never a launch sound', () => {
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

      const rig = createRig();
      gesture();
      playThroughEngine(timeline, rig);

      const firstVisibleSec = Math.min(...masked.map((m) => m.visibleFromTimeSec));
      expect(firstVisibleSec).toBeGreaterThan(0);
      // Never a launch sound for the hidden launch...
      expect(rig.voices.some((v) => v.kind === 'howitzer_discharge' || v.kind === 'mlrs_ignition')).toBe(false);
      // ...and nothing at all is scheduled on the audio clock before the visible window opens.
      for (const voice of rig.voices) {
        expect(voice.startTimeSec).toBeGreaterThanOrEqual(firstVisibleSec);
      }
      const earliest = rig.fake.earliestSourceStart;
      if (earliest !== null) expect(earliest).toBeGreaterThanOrEqual(firstVisibleSec);
      // The incoming rounds that land in bounds are heard as impacts.
      const inBoundsImpacts = timeline.events.filter((e) => e.type === 'projectile_impacted' && !e.outOfBounds);
      expect(rig.voices.filter((v) => v.kind === 'impact')).toHaveLength(inBoundsImpacts.length);
    }
    expect(checkedTimelines).toBeGreaterThan(0);
  });
});
