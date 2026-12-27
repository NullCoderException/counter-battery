// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type {
  AudioEngine,
  CameraFocusTarget,
  ClientSettings,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import type {
  FactionView,
  FriendlyUnitView,
  ImpactContactIntel,
  MatchEngine,
  MatchOutcome,
  ProjectileImpactedEvent,
  ResolutionTimeline,
  WindVector,
} from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';
import {
  COACHING_HINT_MESSAGES,
  COACHING_HINT_PRIORITY,
  STRONG_WIND_MIN_SPEED_METERS_PER_SEC_SQ,
  createCoachingHints,
  type CoachingHintId,
  type CoachingHintInput,
} from '../../src/app/coaching-hints';
import { SETTINGS_STORAGE_KEY } from '../../src/app/settings-store';
import { createMatch } from '../../src/sim';

// ---------------------------------------------------------------------------
// Faction View builders: every scenario is a real player Faction View with a few fields changed.
// ---------------------------------------------------------------------------

const CALM: WindVector = { x: 0, z: -0.5, speed: 0.5, headingDeg: 0 };
const GALE: WindVector = { x: 0, z: -2, speed: 2, headingDeg: 0 };

function baseView(): FactionView {
  const view = createMatch({ seed: 32 }).getFactionView('north');
  return { ...view, wind: CALM, previousWind: null };
}

function withUnit(
  view: FactionView,
  index: number,
  patch: Partial<FriendlyUnitView>,
): FactionView {
  return {
    ...view,
    friendlyUnits: view.friendlyUnits.map((unit, i) => (i === index ? { ...unit, ...patch } : unit)),
  };
}

/** The view right after friendly Unit `index` completed a Fire Action where it stands. */
function afterFiring(view: FactionView, index = 0, lockLevel: 1 | 2 | 3 = 1): FactionView {
  const unit = view.friendlyUnits[index]!;
  return withUnit(view, index, {
    fireActionSpent: true,
    lastFiredPosition: { x: unit.position.x, z: unit.position.z },
    lockResetCleared: false,
    counterBatteryLockLevel: lockLevel,
  });
}

function nextPlayerTurn(view: FactionView, wind: WindVector = CALM): FactionView {
  return {
    ...view,
    turnNumber: view.turnNumber + 1,
    wind,
    previousWind: view.wind,
    friendlyUnits: view.friendlyUnits.map((unit) => ({ ...unit, fireActionSpent: false })),
  };
}

function impactContact(id: string): ImpactContactIntel {
  return {
    id,
    position: { x: 10, y: 0, z: 10 },
    hitBand: 'heavy',
    ageTurns: 0,
    freshness: 'fresh',
    createdOnTurn: 1,
  };
}

function withImpactContact(view: FactionView, id: string): FactionView {
  return {
    ...view,
    intel: { ...view.intel, impactContacts: [...view.intel.impactContacts, impactContact(id)] },
  };
}

function damageTimeline(
  unitId: string,
  shooterSide: 'north' | 'south' = 'south',
  damage = 30,
): ResolutionTimeline {
  const impact: ProjectileImpactedEvent = {
    type: 'projectile_impacted',
    timeSec: 1,
    projectileId: 'p-1',
    shooterSide,
    ordnanceType: 'howitzer_shell_155mm',
    position: { x: 0, y: 0, z: 0 },
    outOfBounds: false,
    craterPatch: null,
    friendlyDamage: [{ unitId, damage, remainingHp: 50, directHit: false }],
  };
  return { viewerSide: 'north', durationSec: 2, events: [impact] };
}

function withEmptyRack(view: FactionView): FactionView {
  return {
    ...view,
    friendlyUnits: view.friendlyUnits.map((u) =>
      u.unitClass === 'mlrs' ? { ...u, needsReload: true } : u,
    ),
  };
}

function withRadar(view: FactionView, patch: Partial<FriendlyUnitView>): FactionView {
  return {
    ...view,
    friendlyUnits: view.friendlyUnits.map((u) =>
      u.unitClass === 'radar' ? { ...u, ...patch } : u,
    ),
  };
}

function withEmOriginZone(view: FactionView): FactionView {
  return {
    ...view,
    intel: {
      ...view.intel,
      originZones: [
        {
          id: 'oz-em',
          sourceUnitId: 'south-radar',
          unitClass: 'radar',
          center: { x: 0, z: 90 },
          radiusMeters: 36,
          lockLevel: 1,
          createdOnTurn: 1,
          ageTurns: 0,
          freshness: 'fresh',
        },
      ],
    },
  };
}

/** One step that triggers exactly the named hint. */
function triggerFor(id: CoachingHintId): CoachingHintInput {
  const start = baseView();
  switch (id) {
    case 'origin_zone':
      return { previous: start, next: afterFiring(start), timeline: null };
    case 'lock_level': {
      const fired = nextPlayerTurn(afterFiring(start));
      return { previous: fired, next: afterFiring(fired, 0, 2), timeline: null };
    }
    case 'unmoved_damage': {
      const fired = afterFiring(start);
      const next = nextPlayerTurn(fired);
      return { previous: fired, next, timeline: damageTimeline(next.friendlyUnits[0]!.id) };
    }
    case 'impact_contact':
      return { previous: start, next: withImpactContact(start, 'ic-1'), timeline: null };
    case 'strong_wind':
      return { previous: start, next: nextPlayerTurn(start, GALE), timeline: null };
    case 'command_pips':
      return { previous: null, next: start, timeline: null };
    case 'empty_rack':
      return { previous: start, next: withEmptyRack(nextPlayerTurn(start)), timeline: null };
    case 'overclock':
      return { previous: start, next: withRadar(start, { overclocked: true }), timeline: null };
    case 'radar_lost':
      return { previous: start, next: withRadar(start, { destroyed: true }), timeline: null };
    case 'em_origin_zone':
      return { previous: start, next: withEmOriginZone(nextPlayerTurn(start)), timeline: null };
  }
}

describe('Coaching hint triggers (issue #81)', () => {
  it('uses one-line messages for every hint', () => {
    expect([...COACHING_HINT_PRIORITY].sort()).toEqual(Object.keys(COACHING_HINT_MESSAGES).sort());
    for (const message of Object.values(COACHING_HINT_MESSAGES)) {
      expect(message).not.toContain('\n');
      expect(message.length).toBeLessThanOrEqual(120);
    }
    expect(COACHING_HINT_MESSAGES.unmoved_damage).toContain('Scoot (M)');
    expect(COACHING_HINT_MESSAGES.origin_zone).toContain('Origin Zone');
    expect(COACHING_HINT_MESSAGES.lock_level).toContain('Counter-Battery Lock');
    expect(COACHING_HINT_MESSAGES.impact_contact).toContain('Impact Contact');
    expect(COACHING_HINT_MESSAGES.strong_wind).toContain('wind compass');
    expect(COACHING_HINT_MESSAGES.command_pips).toContain('3 Command Pips (◆ ◆ ◆)');
    expect(COACHING_HINT_MESSAGES.empty_rack).toContain('Reload it (R) for 1 Command Pip');
  });

  it.each(COACHING_HINT_PRIORITY)('fires "%s" on its trigger and at most once per match', (id) => {
    const hints = createCoachingHints();
    expect(hints.evaluate(triggerFor(id), true)).toBe(id);
    // The same step again may surface a different hint that shares the trigger (a repeat shot
    // is also a Fire Action), but never this one again.
    for (let i = 0; i < 5; i += 1) expect(hints.evaluate(triggerFor(id), true)).not.toBe(id);
    expect(hints.evaluate(triggerFor(id), true)).toBeNull();

    // A new match re-arms it.
    hints.reset();
    expect(hints.evaluate(triggerFor(id), true)).toBe(id);
  });

  it.each(COACHING_HINT_PRIORITY)('never fires "%s" while hints are off, and does not use it up', (id) => {
    const hints = createCoachingHints();
    expect(hints.evaluate(triggerFor(id), false)).toBeNull();
    expect(hints.evaluate(triggerFor(id), false)).toBeNull();
    expect(hints.evaluate(triggerFor(id), true)).toBe(id);
  });

  it('stays silent when nothing changed and once the match is over', () => {
    const hints = createCoachingHints();
    const start = baseView();
    expect(hints.evaluate({ previous: start, next: start, timeline: null }, true)).toBeNull();

    const outcome: MatchOutcome = {
      winner: 'south',
      stats: {
        turnsElapsed: 3,
        cratersCarved: 3,
        seed: 32,
        bySide: {
          north: { shotsFired: 1, hits: 0, survivingUnits: [] },
          south: { shotsFired: 2, hits: 2, survivingUnits: [] },
        },
      },
    };
    const trigger = triggerFor('origin_zone');
    expect(
      hints.evaluate({ ...trigger, next: { ...trigger.next, matchOutcome: outcome } }, true),
    ).toBeNull();
  });

  it('does not take an Overclock for a Fire Action, nor the truck for a gun that stayed put (#112)', () => {
    const start = baseView();
    const truck = start.friendlyUnits.find((u) => u.unitClass === 'radar')!;
    const overclocked = withRadar(start, {
      overclocked: true,
      lastFiredPosition: { x: truck.position.x, z: truck.position.z },
    });
    const hints = createCoachingHints();
    const step = { previous: start, next: overclocked, timeline: null };
    expect(hints.evaluate(step, true)).toBe('overclock');
    expect(hints.evaluate(step, true)).toBeNull();
    const hit = { previous: overclocked, next: overclocked, timeline: damageTimeline(truck.id) };
    expect(hints.evaluate(hit, true)).toBeNull();
  });

  it('opens the match with the Command Pips hint, ahead of strong wind', () => {
    const windy = { ...baseView(), wind: GALE };
    const hints = createCoachingHints();
    expect(hints.evaluate({ previous: null, next: windy, timeline: null }, true)).toBe('command_pips');
    expect(
      hints.evaluate({ previous: windy, next: nextPlayerTurn(windy, GALE), timeline: null }, true),
    ).toBe('strong_wind');
  });

  it('explains the empty rack at the start of a player turn, not right after the Salvo', () => {
    const start = baseView();
    const hints = createCoachingHints();
    const fired = withEmptyRack(start);
    expect(hints.evaluate({ previous: start, next: fired, timeline: null }, true)).toBeNull();
    const enemyTurn = { ...fired, activeSide: 'south' as const };
    expect(hints.evaluate({ previous: fired, next: enemyTurn, timeline: null }, true)).toBeNull();
    // A wreck has no rack to reload.
    const wrecked = {
      ...nextPlayerTurn(fired),
      friendlyUnits: nextPlayerTurn(fired).friendlyUnits.map((u) =>
        u.unitClass === 'mlrs' ? { ...u, destroyed: true } : u,
      ),
    };
    expect(hints.evaluate({ previous: fired, next: wrecked, timeline: null }, true)).toBeNull();
    expect(hints.evaluate({ previous: fired, next: nextPlayerTurn(fired), timeline: null }, true)).toBe(
      'empty_rack',
    );
  });

  it('fires the strong-wind hint only when a player turn starts', () => {
    const windy = { ...baseView(), wind: GALE };
    const hints = createCoachingHints();
    // Same turn, same side: a Scoot or other mid-turn step is not a turn start.
    expect(hints.evaluate({ previous: windy, next: windy, timeline: null }, true)).toBeNull();
    // Just under the threshold.
    const breezy: WindVector = { ...GALE, speed: STRONG_WIND_MIN_SPEED_METERS_PER_SEC_SQ - 0.01 };
    expect(
      hints.evaluate({ previous: windy, next: nextPlayerTurn(windy, breezy), timeline: null }, true),
    ).toBeNull();
    expect(
      hints.evaluate({ previous: windy, next: nextPlayerTurn(windy, GALE), timeline: null }, true),
    ).toBe('strong_wind');
  });

  it('suggests Scoot only for enemy damage on a surviving, mobile Unit that has not moved since firing', () => {
    const fired = afterFiring(baseView());
    const next = nextPlayerTurn(fired);
    const unit = next.friendlyUnits[0]!;
    const evaluate = (view: FactionView, timeline: ResolutionTimeline): CoachingHintId | null =>
      createCoachingHints().evaluate({ previous: fired, next: view, timeline }, true);

    expect(evaluate(next, damageTimeline(unit.id))).toBe('unmoved_damage');
    // Never fired: there is no firing position to have stayed on.
    expect(evaluate(nextPlayerTurn(baseView()), damageTimeline(unit.id))).toBeNull();
    // Scooted away after firing.
    const scooted = withUnit(next, 0, {
      position: { ...unit.position, x: unit.position.x + 20 },
      lockResetCleared: true,
    });
    expect(evaluate(scooted, damageTimeline(unit.id))).toBeNull();
    // The player's own Splash is not return fire.
    expect(evaluate(next, damageTimeline(unit.id, 'north'))).toBeNull();
    // A Pinned Unit cannot Scoot, and a destroyed one is past helping.
    expect(evaluate(withUnit(next, 0, { isPinned: true }), damageTimeline(unit.id))).toBeNull();
    expect(evaluate(withUnit(next, 0, { destroyed: true, hp: 0 }), damageTimeline(unit.id))).toBeNull();
    // A near miss with no damage.
    expect(evaluate(next, damageTimeline(unit.id, 'south', 0))).toBeNull();
  });

  it('shows one hint per step and keeps the others for their next trigger', () => {
    const hints = createCoachingHints();
    const start = baseView();
    // First shot scores an Impact Contact: the Origin Zone hint goes first.
    const firstShot = withImpactContact(afterFiring(start), 'ic-1');
    expect(hints.evaluate({ previous: start, next: firstShot, timeline: null }, true)).toBe('origin_zone');

    // Next turn: fires again from the same spot (Lock rises) and scores another contact.
    const turn2 = nextPlayerTurn(firstShot);
    const secondShot = withImpactContact(afterFiring(turn2, 0, 2), 'ic-2');
    expect(hints.evaluate({ previous: turn2, next: secondShot, timeline: null }, true)).toBe('lock_level');

    const turn3 = nextPlayerTurn(secondShot);
    const thirdShot = withImpactContact(afterFiring(turn3, 0, 3), 'ic-3');
    expect(hints.evaluate({ previous: turn3, next: thirdShot, timeline: null }, true)).toBe('impact_contact');
  });

  it('treats a second Fire Action from the very same spot as a new Origin Zone', () => {
    const hints = createCoachingHints();
    const turn2 = nextPlayerTurn(afterFiring(baseView()));
    // Lock already at L3, so only the Origin Zone trigger can fire here.
    const before = withUnit(turn2, 0, { counterBatteryLockLevel: 3 });
    expect(
      hints.evaluate({ previous: before, next: afterFiring(before, 0, 3), timeline: null }, true),
    ).toBe('origin_zone');
  });

  it('does not trigger the Lock hint on Turn 1 Chaff followed by HE from the same spot', () => {
    const engine = createMatch({ seed: 107, flatTerrain: true });
    const hints = createCoachingHints();
    const v0 = engine.getFactionView('north');
    expect(hints.evaluate({ previous: null, next: v0, timeline: null }, true)).toBe('command_pips');

    const chaffRes = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 90, elevationDeg: 60, powerPct: 30 },
      ordnanceType: 'howitzer_chaff_155mm',
    });
    expect(chaffRes.ok).toBe(true);
    if (!chaffRes.ok) return;
    expect(
      hints.evaluate({ previous: v0, next: chaffRes.view, timeline: chaffRes.timeline }, true),
    ).toBe('origin_zone');

    const heRes = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 90, elevationDeg: 45, powerPct: 40 },
    });
    expect(heRes.ok).toBe(true);
    if (!heRes.ok) return;
    expect(
      hints.evaluate({ previous: chaffRes.view, next: heRes.view, timeline: heRes.timeline }, true),
    ).toBeNull();

    // Staying put into Turn 2 and firing again still rises to L2 and shows the Lock hint.
    expect(engine.dispatch('north', { type: 'end_turn' }).ok).toBe(true);
    expect(engine.dispatch('south', { type: 'end_turn' }).ok).toBe(true);
    const v2 = engine.getFactionView('north');
    const turn2He = engine.dispatch('north', {
      type: 'fire',
      unitId: 'north-howitzer',
      aim: { azimuthDeg: 90, elevationDeg: 45, powerPct: 40 },
    });
    expect(turn2He.ok).toBe(true);
    if (!turn2He.ok) return;
    expect(
      hints.evaluate({ previous: v2, next: turn2He.view, timeline: turn2He.timeline }, true),
    ).toBe('lock_level');
  });
});

// ---------------------------------------------------------------------------
// App wiring: hints reach the top-centre toast and obey the Hints switch.
// ---------------------------------------------------------------------------

class InstantRenderer implements DioramaRenderer {
  mount(_c: HTMLElement, _v: FactionView, _cb: RendererCallbacks): void {}
  syncView(_v: FactionView, _i: InteractionState): void {}
  playTimeline(_t: ResolutionTimeline, _onCue: (cue: PlaybackCue) => void): Promise<void> {
    return Promise.resolve();
  }
  focusCamera(_t: CameraFocusTarget): void {}
  cancelCinematic(): void {}
  dispose(): void {}
}

const silentAudio = (): AudioEngine => ({
  handleCue: () => {},
  applySettings: (_s: ClientSettings) => {},
  dispose: () => {},
});

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

/** A seed whose Turn 1 wind is on the given side of the strong-wind threshold. */
function findSeed(strongWind: boolean, from = 1): number {
  for (let seed = from; seed < 500; seed += 1) {
    const speed = createMatch({ seed }).getFactionView('north').wind.speed;
    if (speed >= STRONG_WIND_MIN_SPEED_METERS_PER_SEC_SQ === strongWind) return seed;
  }
  throw new Error('no seed found');
}

describe('Coaching hints in the app shell (issue #81)', () => {
  let app: AppShellHandle | null = null;
  let roots: HTMLElement[] = [];

  const mount = (options: Parameters<typeof bootstrapApp>[2]): HTMLElement => {
    const diorama = document.createElement('div');
    const hud = document.createElement('div');
    document.body.append(diorama, hud);
    roots = [diorama, hud];
    app = bootstrapApp(diorama, hud, {
      renderer: new InstantRenderer(),
      audio: silentAudio(),
      ...options,
    });
    return hud;
  };

  const hintTexts = (hud: HTMLElement): string[] =>
    [...hud.querySelectorAll('[data-toast-tone="hint"]')].map((el) => el.textContent ?? '');

  const click = (hud: HTMLElement, action: string): void => {
    hud.querySelector<HTMLButtonElement>(`[data-hud-action="${action}"]`)!.click();
  };

  /** The first click only asks, because each of these turns leaves a Command Pip unspent. */
  const endTurn = async (hud: HTMLElement): Promise<void> => {
    click(hud, 'end-turn');
    click(hud, 'end-turn');
    await settle();
  };

  afterEach(() => {
    app?.dispose();
    app = null;
    for (const r of roots) r.remove();
    roots = [];
    window.localStorage.clear();
  });

  it('shows the Origin Zone hint once after the first Fire Action, then the Lock hint on a repeat shot', async () => {
    // From 2: on seed 1 the enemy's first reply destroys the Howitzer that has to fire again.
    const hud = mount({ search: `?seed=${findSeed(false, 2)}` });
    expect(hintTexts(hud)).toEqual([COACHING_HINT_MESSAGES.command_pips]);

    click(hud, 'fire');
    await settle();
    expect(hintTexts(hud)).toContain(COACHING_HINT_MESSAGES.origin_zone);
    // Hints sit in the pointer-transparent toast region, so they never block input.
    const toast = hud.querySelector<HTMLElement>('[data-toast-tone="hint"]')!;
    expect(toast.closest('[data-hud-toasts]')).not.toBeNull();
    expect(toast.querySelector('button, input, a')).toBeNull();

    await endTurn(hud);
    click(hud, 'fire');
    await settle();
    const texts = hintTexts(hud);
    expect(texts.filter((t) => t === COACHING_HINT_MESSAGES.origin_zone)).toHaveLength(1);
    expect(texts).toContain(COACHING_HINT_MESSAGES.lock_level);
    expect(new Set(texts).size).toBe(texts.length);
  });

  it('holds the Turn 1 hint back until Start Match closes the Match-Start modal', () => {
    const seed = findSeed(true);
    const hud = mount({ search: '', randomSeed: () => seed });
    expect(hud.querySelector<HTMLElement>('[data-match-start-modal]')?.hidden).toBe(false);
    expect(hintTexts(hud)).toEqual([]);
    click(hud, 'start-match');
    expect(hintTexts(hud)).toEqual([COACHING_HINT_MESSAGES.command_pips]);
  });

  it('shows no hint at all while the Hints switch is off', async () => {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ hints: false }));
    const hud = mount({ search: `?seed=${findSeed(true)}` });
    expect(
      hud.querySelector('[data-hud-action="toggle-hints"]')!.getAttribute('aria-pressed'),
    ).toBe('false');
    click(hud, 'fire');
    await settle();
    await endTurn(hud);
    click(hud, 'fire');
    await settle();
    expect(hintTexts(hud)).toEqual([]);
  });

  it('lets the player switch hints off for good from the settings panel', async () => {
    const hud = mount({ search: `?seed=${findSeed(false)}` });
    const toggle = hud.querySelector<HTMLButtonElement>('[data-hud-action="toggle-hints"]')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    toggle.click();
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY)!)).toEqual({ hints: false });

    const before = hintTexts(hud);
    click(hud, 'fire');
    await settle();
    expect(hintTexts(hud)).toEqual(before);

    // Switching back on resumes hints, and that choice is stored too.
    toggle.click();
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY)!)).toEqual({ hints: true });
    await endTurn(hud);
    click(hud, 'fire');
    await settle();
    expect(hintTexts(hud).length).toBeGreaterThan(before.length);
  });

  /** A real engine whose first player Fire Action ends the match. */
  const engineEndingOnFire = (seed: number): MatchEngine => {
    const real = createMatch({ seed });
    const outcome: MatchOutcome = {
      winner: 'north',
      stats: {
        turnsElapsed: 1,
        cratersCarved: 1,
        seed,
        bySide: {
          north: { shotsFired: 1, hits: 1, survivingUnits: [] },
          south: { shotsFired: 0, hits: 0, survivingUnits: [] },
        },
      },
    };
    return {
      getFactionView: (side) => real.getFactionView(side),
      dispatch: (side, command) => {
        const result = real.dispatch(side, command);
        if (!result.ok || command.type !== 'fire') return result;
        return { ...result, view: { ...result.view, matchOutcome: outcome } };
      },
      getIncomingTimeline: (viewerSide) => real.getIncomingTimeline(viewerSide),
      exportSnapshot: () => real.exportSnapshot(),
      isMatchOver: () => real.isMatchOver(),
      getRevealedHistory: () => real.getRevealedHistory(),
    };
  };

  it('switches hints off by default after the first completed match', async () => {
    const seed = findSeed(false);
    const hud = mount({ search: `?seed=${seed}`, engine: engineEndingOnFire(seed) });
    const toggle = hud.querySelector<HTMLButtonElement>('[data-hud-action="toggle-hints"]')!;
    expect(toggle.getAttribute('aria-pressed')).toBe('true');

    click(hud, 'fire');
    await settle();
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY)!)).toEqual({ hints: false });
  });

  it('keeps hints on after a completed match when the player switched them on explicitly', async () => {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ hints: true }));
    const seed = findSeed(false);
    const hud = mount({ search: `?seed=${seed}`, engine: engineEndingOnFire(seed) });
    click(hud, 'fire');
    await settle();
    expect(
      hud.querySelector('[data-hud-action="toggle-hints"]')!.getAttribute('aria-pressed'),
    ).toBe('true');
    expect(JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY)!)).toEqual({ hints: true });
  });
});
