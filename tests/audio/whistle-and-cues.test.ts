// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { PlaybackCue } from '../../src/contracts/client';
import { DEFAULT_CLIENT_SETTINGS } from '../../src/contracts/client';
import {
  UNIT_PROFILES,
  type JsonObject,
  type MaskedProjectileLaunchedEvent,
  type MatchSnapshot,
  type OrdnanceType,
  type ResolutionTimeline,
} from '../../src/contracts/sim';
import { createAudioEngine, type ProceduralAudioEngine, type VoiceTraceEvent } from '../../src/audio';
import { createTimelinePlayer } from '../../src/render/timeline-player';
import { createAiCommander, createMatch, restoreMatch, solveAimForTarget } from '../../src/sim';
import { FakeAudioContext, asAudioContext } from './fake-audio-context';

interface Rig {
  readonly engine: ProceduralAudioEngine;
  readonly fake: FakeAudioContext;
  readonly voices: VoiceTraceEvent[];
}

const engines: ProceduralAudioEngine[] = [];

function createRig(): Rig {
  const fake = new FakeAudioContext();
  const voices: VoiceTraceEvent[] = [];
  const engine = createAudioEngine({
    createContext: () => asAudioContext(fake),
    random: () => 0.5,
    onVoice: (event) => voices.push(event),
  });
  engines.push(engine);
  window.dispatchEvent(new Event('pointerdown'));
  return { engine, fake, voices };
}

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
});

const ZERO = { x: 0, y: 0, z: 0 } as const;
let cueSeq = 0;

function visible(ordnanceType: OrdnanceType, visibleWindowSec?: number, projectileId?: string): PlaybackCue {
  cueSeq += 1;
  return {
    type: 'projectile_visible',
    timeSec: 0,
    projectileId: projectileId ?? `m-${cueSeq}`,
    unitClass: ordnanceType === 'mlrs_rocket' ? 'mlrs' : 'howitzer',
    ordnanceType,
    position: { x: 0, y: 60, z: 0 },
    ...(visibleWindowSec === undefined ? {} : { visibleWindowSec }),
  };
}
function impacted(ordnanceType: OrdnanceType, projectileId: string): PlaybackCue {
  return { type: 'projectile_impacted', timeSec: 0, projectileId, shooterSide: 'south', ordnanceType, position: ZERO };
}
const INTEL_AGE = { ageTurns: 0, freshness: 'fresh', createdOnTurn: 1 } as const;
const ORIGIN_ZONE_CUE: PlaybackCue = {
  type: 'origin_zone_plotted',
  timeSec: 0,
  intel: {
    id: 'oz-1',
    sourceUnitId: 'src-1',
    unitClass: 'howitzer',
    center: { x: 0, z: 0 },
    radiusMeters: 40,
    lockLevel: 1,
    ...INTEL_AGE,
  },
};
const IMPACT_CONTACT_CUE: PlaybackCue = {
  type: 'impact_contact',
  timeSec: 0,
  intel: { id: 'ic-1', position: ZERO, hitBand: 'direct', ...INTEL_AGE },
};

const maskedOf = (timeline: ResolutionTimeline): MaskedProjectileLaunchedEvent[] =>
  timeline.events.filter(
    (e): e is MaskedProjectileLaunchedEvent =>
      e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
  );

/**
 * Plays a timeline through the real timeline player with the fake audio clock locked to the
 * playback clock. Steps are 20 ms, shortened so a frame lands exactly on every visible-window
 * start and every impact; the whistle start can then be compared to the window start itself.
 */
function playThroughEngine(timeline: ResolutionTimeline, rig: Rig): PlaybackCue[] {
  const player = createTimelinePlayer({
    onShellPose: () => {},
    onShellVisibility: () => {},
    onApplyCraterPatch: () => {},
    onImpactEffect: () => {},
  });
  const stops = [...new Set(maskedOf(timeline).flatMap((m) => [m.visibleFromTimeSec, m.impactTimeSec]))].sort(
    (a, b) => a - b,
  );
  const cues: PlaybackCue[] = [];
  void player.play(timeline, (cue) => {
    cues.push(cue);
    rig.engine.handleCue(cue);
  });
  let elapsed = 0;
  for (let i = 0; i < 20000 && player.isPlaying(); i += 1) {
    while (stops.length > 0 && stops[0]! <= elapsed) stops.shift();
    const dt = Math.min(0.02, stops.length > 0 ? stops[0]! - elapsed : 0.02);
    elapsed += dt;
    rig.fake.advanceTo(elapsed);
    player.tick(dt);
  }
  expect(player.isPlaying()).toBe(false);
  return cues;
}

/** Scheduled value events of every band-pass centre frequency, in creation order. */
const frequencyPlans = (fake: FakeAudioContext) =>
  fake.filters.filter((f) => f.type === 'bandpass').map((f) => f.frequency.events);

describe('Incoming whistle (issue #82)', () => {
  it('ACCEPTANCE: the whistle starts at the visible-window start of each masked incoming projectile, for both ordnance types', () => {
    const heardOrdnance = new Set<OrdnanceType>();
    for (const seed of [4001, 4002]) {
      const match = createMatch({ seed });
      const southAi = createAiCommander({ side: 'south', seed, difficulty: 'standard' });
      const pView = match.getFactionView('north');
      const dz = pView.intel.deploymentZone!;
      const howitzer = pView.friendlyUnits.find((u) => u.unitClass === 'howitzer')!;
      const solved = solveAimForTarget(pView, howitzer.id, { x: dz.center.x, y: 12, z: dz.center.z }, 45);
      match.dispatch('north', {
        type: 'fire',
        unitId: howitzer.id,
        aim: { azimuthDeg: solved.azimuthDeg, elevationDeg: 45, powerPct: solved.powerPct },
      });
      // Two AI turns: on these seeds the first answers with an MLRS Salvo, the second with a shell.
      for (let turn = 0; turn < 2; turn += 1) {
        match.dispatch('north', { type: 'end_turn' });
        southAi.playTurn(match);
        const timeline = match.getIncomingTimeline('north')!;
        const masked = maskedOf(timeline);
        expect(masked.length).toBeGreaterThan(0);

        const rig = createRig();
        const cues = playThroughEngine(timeline, rig);
        const whistles = rig.voices.filter((v) => v.kind === 'incoming_whistle');
        expect(whistles).toHaveLength(masked.length);

        const visibleCues = cues.filter((c) => c.type === 'projectile_visible');
        masked.forEach((m, i) => {
          heardOrdnance.add(m.ordnanceType);
          const cue = visibleCues.find((c) => c.type === 'projectile_visible' && c.projectileId === m.projectileId);
          expect(cue).toBeDefined();
          // Cues arrive in masked-launch order, so the i-th whistle belongs to the i-th launch.
          const whistle = whistles[i]!;
          expect(whistle.startTimeSec).toBeCloseTo(m.visibleFromTimeSec, 9);
          // Its length is the visible window (plus a few ms of release), so it ends on the impact.
          const windowSec = m.impactTimeSec - m.visibleFromTimeSec;
          expect(whistle.durationSec).toBeGreaterThanOrEqual(windowSec);
          expect(whistle.durationSec).toBeLessThan(windowSec + 0.06);
          expect(whistle.startTimeSec + whistle.durationSec).toBeLessThan(m.impactTimeSec + 0.06);
        });
        // Nothing at all is scheduled on the audio clock before the first visible window.
        const firstVisibleSec = Math.min(...masked.map((m) => m.visibleFromTimeSec));
        expect(firstVisibleSec).toBeGreaterThan(0);
        expect(rig.fake.earliestSourceStart!).toBeGreaterThanOrEqual(firstVisibleSec - 1e-9);
        // And no launch sound gives the hidden launch away.
        expect(rig.voices.some((v) => v.kind === 'howitzer_discharge' || v.kind === 'mlrs_ignition')).toBe(false);
      }
    }
    expect([...heardOrdnance].sort()).toEqual(['howitzer_shell_155mm', 'mlrs_rocket']);
  });

  it('is rushing noise with no oscillator in it (issue #108)', () => {
    for (const ordnanceType of ['howitzer_shell_155mm', 'mlrs_rocket'] as const) {
      const rig = createRig();
      rig.engine.handleCue(visible(ordnanceType, 0.9));
      expect(rig.fake.sources.length).toBeGreaterThan(0);
      expect(rig.fake.sources.every((s) => s.kind === 'buffer-source')).toBe(true);
    }
  });

  it('takes its pitch and length from the visible window only', () => {
    for (const ordnanceType of ['howitzer_shell_155mm', 'mlrs_rocket'] as const) {
      const short = createRig();
      short.engine.handleCue(visible(ordnanceType, 0.4));
      const long = createRig();
      long.engine.handleCue(visible(ordnanceType, 0.9));

      expect(short.voices[0]!.durationSec).toBeCloseTo(0.44, 6);
      expect(long.voices[0]!.durationSec).toBeCloseTo(0.94, 6);
      const shortPlan = frequencyPlans(short.fake);
      const longPlan = frequencyPlans(long.fake);
      expect(shortPlan.length).toBeGreaterThan(0);
      shortPlan.forEach((events, i) => {
        const [fromShort, toShort] = events;
        const [fromLong, toLong] = longPlan[i]!;
        // Same start and end pitch whatever the window; the glide just spans the window.
        expect(fromShort!.value).toBe(fromLong!.value);
        expect(toShort!.value).toBe(toLong!.value);
        expect(toShort!.value).toBeLessThan(fromShort!.value);
        expect(toShort!.time).toBeCloseTo(0.4, 9);
        expect(toLong!.time).toBeCloseTo(0.9, 9);
      });
    }
    // The two ordnance types are told apart by pitch, as their projectiles are by sight.
    const shell = createRig();
    shell.engine.handleCue(visible('howitzer_shell_155mm', 0.9));
    const rocket = createRig();
    rocket.engine.handleCue(visible('mlrs_rocket', 0.9));
    expect(frequencyPlans(rocket.fake)[0]![0]!.value).toBeGreaterThan(frequencyPlans(shell.fake)[0]![0]!.value);
  });

  it('ends on its own impact when playback is fast-forwarded, and plays without a window length', () => {
    const rig = createRig();
    rig.engine.handleCue(visible('howitzer_shell_155mm', 0.9, 'a'));
    const whistleSources = [...rig.fake.sources];
    rig.engine.handleCue(visible('howitzer_shell_155mm', 0.9, 'b'));
    const otherWhistleSources = rig.fake.sources.slice(whistleSources.length);
    expect(rig.engine.activeVoiceCount).toBe(2);

    rig.fake.advanceTo(0.1);
    rig.engine.handleCue(impacted('howitzer_shell_155mm', 'a'));
    // Whistle "a" is cut at the impact; whistle "b" and the impact itself keep sounding.
    for (const source of whistleSources) expect(source.stopTime!).toBeLessThanOrEqual(0.1 + 0.03 + 1e-9);
    for (const source of otherWhistleSources) expect(source.stopTime!).toBeGreaterThan(0.9);
    expect(rig.voices.map((v) => v.kind)).toEqual(['incoming_whistle', 'incoming_whistle', 'impact']);
    expect(rig.engine.activeVoiceCount).toBe(2);

    // A cue from an emitter that does not know the window still whistles, for a default length.
    const bare = createRig();
    bare.engine.handleCue(visible('mlrs_rocket'));
    expect(bare.voices[0]!.kind).toBe('incoming_whistle');
    expect(bare.voices[0]!.durationSec).toBeGreaterThan(0.5);
  });
});

function scootOnlyAiTurnSnapshot(): MatchSnapshot {
  // A solo AI MLRS on Reload Cooldown: its whole turn is a silent repositioning Scoot.
  const overrides: JsonObject =     {
        turnNumber: 3,
        activeSide: 'south',
        wind: { x: 0, z: 0, speed: 0, headingDeg: 0 },
        units: [
          {
            id: 'north-howitzer',
            side: 'north',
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
            id: 'north-mlrs',
            side: 'north',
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
            id: 'south-howitzer',
            side: 'south',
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
            id: 'south-mlrs',
            side: 'south',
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
      };
  const base = createMatch({ seed: 4040, flatTerrain: true });
  const snap = JSON.parse(JSON.stringify(base.exportSnapshot())) as MatchSnapshot;
  return { ...snap, state: { ...snap.state, ...overrides } };
}

describe('Leak rule for the new sounds (issue #82)', () => {
  it('ACCEPTANCE: an AI turn that only scoots produces no sound', () => {
    const match = restoreMatch(scootOnlyAiTurnSnapshot());
    const southAi = createAiCommander({ side: 'south', seed: 4040, difficulty: 'standard' });
    const before = match.getFactionView('south').friendlyUnits.find((u) => u.id === 'south-mlrs')!.position;
    southAi.playTurn(match);
    const timeline = match.getIncomingTimeline('north')!;
    const after = match.getFactionView('south').friendlyUnits.find((u) => u.id === 'south-mlrs')!.position;
    // The AI really did Scoot, and the player's timeline holds only the held-fire beat.
    expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeGreaterThan(1);
    expect(timeline.events.some((e) => e.type === 'turn_held_fire')).toBe(true);
    expect(timeline.events.some((e) => e.type === 'projectile_launched')).toBe(false);

    const rig = createRig();
    rig.engine.applySettings(DEFAULT_CLIENT_SETTINGS);
    const cues = playThroughEngine(timeline, rig);
    expect(cues.map((c) => c.type)).toContain('turn_held_fire');
    expect(rig.voices).toHaveLength(0);
    expect(rig.fake.sources).toHaveLength(0);
    expect(rig.engine.activeVoiceCount).toBe(0);
  });
});

describe('Intel cues, Scoot cue and interface sounds (issue #82)', () => {
  it('pings on a new Origin Zone, clicks on a new Impact Contact, and revs on a friendly Scoot start', () => {
    const rig = createRig();
    rig.engine.handleCue(ORIGIN_ZONE_CUE);
    rig.engine.handleCue(IMPACT_CONTACT_CUE);
    rig.engine.handleCue({ type: 'unit_scoot_started', timeSec: 0, unitId: 'north-howitzer', position: ZERO });
    rig.engine.handleCue({ type: 'unit_scoot_ended', timeSec: 0, unitId: 'north-howitzer', position: ZERO });
    expect(rig.voices.map((v) => v.kind)).toEqual(['radar_ping', 'radio_click', 'unit_scoot']);
  });

  it('the radio click is the same for every hit band', () => {
    const levels = (['direct', 'heavy', 'light'] as const).map((hitBand) => {
      const rig = createRig();
      rig.engine.handleCue({ type: 'impact_contact', timeSec: 0, intel: { id: 'ic', position: ZERO, hitBand, ...INTEL_AGE } });
      return { level: rig.voices[0]!.level, duration: rig.voices[0]!.durationSec, sources: rig.fake.sources.length };
    });
    expect(levels[1]).toEqual(levels[0]);
    expect(levels[2]).toEqual(levels[0]);
  });

  it('plays the three interface sounds, each distinct and far quieter than an impact', () => {
    const rig = createRig();
    rig.engine.playInterfaceSound('unit_select');
    rig.engine.playInterfaceSound('mode_toggle');
    rig.engine.playInterfaceSound('fire_confirm');
    expect(rig.voices.map((v) => v.kind)).toEqual(['ui_unit_select', 'ui_mode_toggle', 'ui_fire_confirm']);
    rig.engine.handleCue(ORIGIN_ZONE_CUE);
    rig.engine.handleCue(IMPACT_CONTACT_CUE);
    for (const voice of rig.voices) {
      expect(voice.level).toBeLessThanOrEqual(0.25);
      expect(voice.durationSec).toBeLessThan(0.6);
    }
  });

  it('plays a repeated quiet sound once per frame, so a fast-forwarded Salvo does not stack clicks', () => {
    const rig = createRig();
    for (let i = 0; i < UNIT_PROFILES.mlrs.salvoCount; i += 1) rig.engine.handleCue(IMPACT_CONTACT_CUE);
    rig.engine.playInterfaceSound('unit_select');
    rig.engine.playInterfaceSound('unit_select');
    expect(rig.voices.map((v) => v.kind)).toEqual(['radio_click', 'ui_unit_select']);
    rig.fake.advanceTo(0.2);
    rig.engine.handleCue(IMPACT_CONTACT_CUE);
    expect(rig.voices.filter((v) => v.kind === 'radio_click')).toHaveLength(2);
  });

  it('respects mute and the first-gesture rule like every other sound', () => {
    const rig = createRig();
    rig.engine.applySettings({ ...DEFAULT_CLIENT_SETTINGS, muted: true });
    rig.engine.playInterfaceSound('fire_confirm');
    rig.engine.handleCue(visible('howitzer_shell_155mm', 0.9));
    rig.engine.handleCue(ORIGIN_ZONE_CUE);
    expect(rig.voices).toHaveLength(0);
    // Unmuting right away plays the sound: a muted attempt does not count as a repeat.
    rig.engine.applySettings(DEFAULT_CLIENT_SETTINGS);
    rig.engine.playInterfaceSound('fire_confirm');
    expect(rig.voices.map((v) => v.kind)).toEqual(['ui_fire_confirm']);

    const noGesture = createAudioEngine({ createContext: () => asAudioContext(new FakeAudioContext()) });
    engines.push(noGesture);
    expect(() => noGesture.playInterfaceSound('unit_select')).not.toThrow();
    expect(noGesture.activeVoiceCount).toBe(0);
  });
});
