// @vitest-environment jsdom
/**
 * Full-match soak test (issue #121): a scripted bot plays complete matches through the real
 * coordinator, HUD, MatchEngine and Fair AI. Only the renderer is a stand-in, and it resolves
 * every timeline at once. After every step the HUD must be usable and nothing the app hands to
 * the renderer or the HUD may give away a hidden enemy Unit (ADR-0001).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRng } from '../../scripts/balance/rng';
import type { ActionCommand, PlaytestBot } from '../../scripts/balance/bots';
import { findBot, makeProfile } from '../../scripts/balance/bots';
import { chooseScootDestination, chooseShot } from '../../scripts/balance/player-bot';
import { bootstrapApp, type AppShellHandle } from '../../src/app';
import type {
  DioramaRenderer,
  HudState,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import {
  fireActionPipCost,
  hasRadar,
  isArmed,
  isChaff,
  type DifficultyPreset,
  type FactionView,
  type FriendlyUnitView,
  type MatchEngine,
  type ResolutionTimeline,
  type Vec2,
} from '../../src/contracts/sim';
import { computeScootField, sampleScootPath } from '../../src/sim';
import { mountHud } from '../../src/ui';

/** Every engine the app creates, so the test can compare what is shown with what is true. */
const engines = vi.hoisted((): MatchEngine[] => []);
vi.mock(import('../../src/sim'), async (importOriginal) => {
  const sim = await importOriginal();
  return {
    ...sim,
    createMatch: (config) => {
      const engine = sim.createMatch(config);
      engines.push(engine);
      return engine;
    },
  };
});

const liveEngine = () => engines.at(-1)!;

interface TrueUnit extends Vec2 {
  readonly side: string;
  readonly hp: number;
}

function hiddenEnemies(): TrueUnit[] {
  const units = liveEngine().exportSnapshot().state.units as unknown as TrueUnit[];
  return units.filter((u) => u.side === 'south' && u.hp > 0);
}

/** Fails if `value` holds, at any depth, the exact ground position of a hidden enemy Unit. */
function expectNoHiddenPosition(value: unknown, enemies: readonly TrueUnit[], where: string): void {
  if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value)) return;
  const { x, z } = value as Partial<Vec2>;
  if (x !== undefined && enemies.some((e) => e.x === x && e.z === z)) {
    throw new Error(`${where} exposes a hidden enemy Unit at (${x}, ${z}).`);
  }
  for (const [key, child] of Object.entries(value)) {
    expectNoHiddenPosition(child, enemies, `${where}.${key}`);
  }
}

/** All that a player may learn about an incoming projectile. */
const MASKED_LAUNCH_FIELDS = [
  'entryPosition',
  'entryVelocity',
  'impactTimeSec',
  'ordnanceType',
  'outOfBounds',
  'projectileId',
  'shooterSide',
  'timeSec',
  'type',
  'unitClass',
  'visibility',
  'visibleFromTimeSec',
  'windAccel',
];

function expectNoTimelineLeak(timeline: ResolutionTimeline): void {
  expect(timeline.viewerSide).toBe('north');
  for (const event of timeline.events) {
    if (event.type === 'unit_moved') expect(event.side).toBe('north');
    if (event.type === 'projectile_launched' && event.shooterSide === 'south') {
      // The enemy may have Scooted since, so its launch point is caught by shape, not by position.
      expect(event.visibility).toBe('masked_incoming');
      expect(Object.keys(event).sort()).toEqual(MASKED_LAUNCH_FIELDS);
    }
    if (event.type === 'projectile_impacted') {
      for (const report of event.friendlyDamage) expect(report.unitId).toMatch(/^north-/);
    }
  }
}

/** The cues the real renderer would send for a timeline, all at once. */
function cuesFor(timeline: ResolutionTimeline): PlaybackCue[] {
  return timeline.events.flatMap((e): PlaybackCue[] => {
    const { timeSec } = e;
    switch (e.type) {
      case 'projectile_launched':
        return e.visibility === 'masked_incoming' && !isChaff(e.ordnanceType)
          ? [{ type: 'incoming_visible', timeSec, unitClass: e.unitClass }]
          : [];
      case 'projectile_impacted': {
        const { projectileId, shooterSide, ordnanceType, position, outOfBounds } = e;
        return outOfBounds
          ? []
          : [{ type: 'projectile_impacted', timeSec, projectileId, shooterSide, ordnanceType, position }];
      }
      case 'impact_contact_plotted':
        return [{ type: 'impact_contact', timeSec, intel: e.intel }];
      case 'origin_zone_plotted':
        return [{ type: 'origin_zone_plotted', timeSec, intel: e.intel }];
      case 'unit_destroyed':
        return [{ type: 'unit_destroyed', timeSec, wreck: e.wreck }];
      case 'turn_held_fire':
        return [{ type: 'turn_held_fire', timeSec, durationSec: e.durationSec, side: e.side }];
      default:
        return [];
    }
  });
}

class InstantRenderer implements DioramaRenderer {
  view!: FactionView;
  interaction!: InteractionState;
  callbacks!: RendererCallbacks;
  timelines: ResolutionTimeline[] = [];

  mount(_container: HTMLElement, view: FactionView, callbacks: RendererCallbacks): void {
    this.view = view;
    this.callbacks = callbacks;
  }
  syncView(view: FactionView, interaction: InteractionState): void {
    this.view = view;
    this.interaction = interaction;
  }
  playTimeline(timeline: ResolutionTimeline, onCue: (cue: PlaybackCue) => void): Promise<void> {
    this.timelines.push(timeline);
    for (const cue of cuesFor(timeline)) onCue(cue);
    return Promise.resolve();
  }
  focusCamera(): void {}
  cancelCinematic(): void {}
  dispose(): void {}
}

/** Lets the coordinator's awaits on already-resolved playback run to completion. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

/** A short drive, so that most of the Movement Budget it buys is left for after the shot. */
function shortLeg(view: FactionView, unit: FriendlyUnitView): Vec2 | null {
  const field = computeScootField(view, unit.id);
  for (let deg = 0; deg < 360; deg += 45) {
    const rad = (deg * Math.PI) / 180;
    const to = { x: unit.position.x + 4 * Math.sin(rad), z: unit.position.z + 4 * Math.cos(rad) };
    if (sampleScootPath(field, to).valid) return to;
  }
  return null;
}

/**
 * Works through ways to spend the Command Pips, one per turn: `Fire + Fire`, a Scoot split
 * around a Fire Action, `Reload + Fire` with the Reload's free Scoot, `Scoot + Scoot`, and `Overclock + Fire`
 * with the Radar Truck left where it is. A step that is not open is skipped.
 */
const pipDrill: PlaytestBot = {
  name: 'pip-drill',
  description: 'Cycles through the main ways to spend a turn.',
  start: ({ rng, windCompensation }) => ({
    nextCommand(view, done) {
      const living = view.friendlyUnits.filter((u) => !u.destroyed);
      const fire = () => {
        const shot = chooseShot(view, rng, windCompensation);
        return shot && ({ type: 'fire', unitId: shot.unit.id, aim: shot.aim } as const);
      };
      const reload = () => {
        const empty = living.find((u) => u.needsReload);
        return empty && view.remainingCommandPips > 0
          ? ({ type: 'reload', unitId: empty.id } as const)
          : null;
      };
      const scoot = (unit = living.find((u) => !u.isPinned)) => {
        const destination = unit && chooseScootDestination(view, unit, rng);
        return destination ? ({ type: 'move', unitId: unit.id, destination } as const) : null;
      };
      const last = done.at(-1);
      const next = () => {
        switch (view.turnNumber % 5) {
          case 1:
            return fire() ?? reload();
          case 2: {
            const gunner = living.find((u) => isArmed(u.unitClass) && !u.needsReload && !u.isPinned);
            if (!last) {
              const destination = gunner && shortLeg(view, gunner);
              return destination ? ({ type: 'move', unitId: gunner.id, destination } as const) : fire();
            }
            if (last.type === 'move' && done.length === 1) {
              const shot = chooseShot(view, rng, windCompensation, gunner ? [gunner] : []);
              return shot && ({ type: 'fire', unitId: shot.unit.id, aim: shot.aim } as const);
            }
            const shooter = living.find((u) => u.id === last.unitId);
            const destination =
              last.type === 'fire' && shooter && shooter.remainingBudgetMeters > 5
                ? shortLeg(view, shooter)
                : null;
            return destination ? ({ type: 'move', unitId: last.unitId, destination } as const) : null;
          }
          case 3:
            if (last?.type === 'move') return null;
            // The Movement Budget that came with the Reload gets the shooter clear afterwards.
            if (last?.type === 'fire' && done.length > 1) return scoot(living.find((u) => u.id === last.unitId));
            return done.length === 0 ? (reload() ?? fire()) : (fire() ?? scoot());
          case 4: {
            const truck = living.find((u) => hasRadar(u.unitClass));
            return truck && !truck.overclocked
              ? ({ type: 'overclock_radar', unitId: truck.id } as const)
              : fire();
          }
          default:
            return view.remainingCommandPips > 0 ? scoot() : null;
        }
      };
      return next() ?? { type: 'end_turn' };
    },
  }),
};

/** Each entry is set up in the Match-Start modal; its later seeds follow through New Match. */
const SOAK: readonly {
  readonly difficulty: DifficultyPreset;
  readonly bot: PlaytestBot;
  readonly seeds: readonly number[];
}[] = [
  { difficulty: 'recruit', bot: makeProfile('always', true).bot, seeds: [2, 3] },
  { difficulty: 'veteran', bot: makeProfile('always', true).bot, seeds: [5] },
  { difficulty: 'recruit', bot: pipDrill, seeds: [12, 14] },
  // Hunts the Radar Truck that pip-drill leaves standing after an Overclock.
  { difficulty: 'veteran', bot: pipDrill, seeds: [10, 11, 13] },
  { difficulty: 'standard', bot: findBot('chaff-camper'), seeds: [26] },
];

describe('full-match playtest soak (#121)', () => {
  let app: AppShellHandle | null = null;

  afterEach(() => {
    app?.dispose();
    app = null;
    document.body.replaceChildren();
    engines.length = 0;
    vi.restoreAllMocks();
  });

  it('plays complete matches back to back without errors, deadlocks or leaks', async () => {
    const consoleError = vi.spyOn(console, 'error');
    const diorama = document.createElement('div');
    const hud = document.createElement('div');
    document.body.append(diorama, hud);
    const renderer = new InstantRenderer();
    let hudState!: HudState;
    let nextSeed = 0;
    app = bootstrapApp(diorama, hud, {
      renderer,
      search: '',
      randomSeed: () => nextSeed,
      mountHudFn: (container, handlers) => {
        const controller = mountHud(container, handlers);
        return {
          ...controller,
          update: (state) => {
            hudState = state;
            controller.update(state);
          },
        };
      },
    });

    const find = <T extends HTMLElement>(selector: string): T => {
      const el = hud.querySelector<T>(selector);
      if (!el) throw new Error(`No HUD element matches ${selector}.`);
      return el;
    };
    const button = (action: string) => find<HTMLButtonElement>(`[data-hud-action="${action}"]`);
    const press = (el: HTMLButtonElement): void => {
      expect(el.disabled, `${el.textContent} is disabled`).toBe(false);
      el.click();
    };
    const setAim = (field: string, value: number): void => {
      const input = find<HTMLInputElement>(`[data-hud-input="${field}"]`);
      expect(input.disabled).toBe(false);
      input.value = String(value);
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };

    /** Holds after every settled step of a live match. */
    const checkLiveStep = (): void => {
      const { view } = renderer;
      const enemies = hiddenEnemies();
      expect(view.viewerSide).toBe('north');
      expect(view.friendlyUnits.every((u) => u.id.startsWith('north-'))).toBe(true);
      for (const enemy of view.opposingUnits) {
        expect(Object.keys(enemy).sort()).toEqual(['id', 'unitClass', 'visibility']);
      }
      expectNoHiddenPosition(view, enemies, 'view');
      expectNoHiddenPosition(renderer.interaction, enemies, 'interaction');
      expectNoHiddenPosition(hudState, enemies, 'hudState');
      expect(hudState.reveal ?? null).toBeNull();
      expect(renderer.interaction.reveal ?? null).toBeNull();

      // It is the player's turn and the HUD offers a way forward.
      expect(view.activeSide).toBe('north');
      expect(find('[data-hud-fire-dock]').dataset.playbackActive).toBe('false');
      expect(button('end-turn').disabled).toBe(false);
      const selected = view.friendlyUnits.find((u) => u.id === hudState.selectedUnitId);
      expect(selected?.destroyed).toBe(false);
      const hasPip = view.remainingCommandPips > 0;
      const canPayToFire = view.remainingCommandPips >= hudState.firePipCost;
      const empty = selected!.needsReload;
      const isTruck = hasRadar(selected!.unitClass);
      expect(button('fire').hidden).toBe(empty || isTruck);
      expect(button('overclock').hidden).toBe(!isTruck);
      const truck = view.friendlyUnits.find((u) => hasRadar(u.unitClass))!;
      expect(button('overclock').disabled).toBe(!hasPip || truck.destroyed || truck.overclocked);
      expect(find('[data-hud-radar-status]').dataset.radarStatus).toBe(
        truck.destroyed ? 'fallback' : truck.overclocked ? 'overclocked' : 'passive',
      );
      expect(button('reload').hidden).toBe(!empty);
      expect(button('fire').disabled).toBe(
        !canPayToFire ||
          empty ||
          isTruck ||
          (selected!.fireActionSpent && hudState.ordnance !== 'chaff'),
      );
      expect(button('reload').disabled).toBe(!hasPip || !empty);
      expect(find('[data-hud-command-pips]').dataset.pipsLeft).toBe(
        String(view.remainingCommandPips),
      );
    };
    const afterStep = async (): Promise<void> => {
      await settle();
      const enemies = hiddenEnemies();
      for (const timeline of renderer.timelines) {
        expectNoTimelineLeak(timeline);
        expectNoHiddenPosition(timeline, enemies, 'timeline');
      }
      renderer.timelines = [];
      if (renderer.view.matchOutcome === null) checkLiveStep();
    };

    const act = async (command: ActionCommand): Promise<void> => {
      press(find(`[data-unit-card="${command.unitId}"]`));
      if (command.type === 'move') {
        press(find('[data-hud-mode-btn="scoot"]'));
        const point = { ...command.destination, y: 0 };
        renderer.callbacks.onTerrainHover(point);
        expect(renderer.interaction.hoveredScootPath?.valid).toBe(true);
        renderer.callbacks.onTerrainClick(point, {
          shiftKey: false,
          altKey: false,
          ctrlKey: false,
          metaKey: false,
        });
      } else if (command.type === 'reload') {
        press(button('reload'));
      } else if (command.type === 'overclock_radar') {
        press(button('overclock'));
      } else {
        if (hudState.mode !== 'aim') press(find('[data-hud-mode-btn="aim"]'));
        setAim('azimuth', command.aim.azimuthDeg);
        setAim('elevation', command.aim.elevationDeg);
        setAim('power', command.aim.powerPct);
        if (command.ordnanceType) {
          press(find('[data-hud-ordnance-btn="chaff"]'));
          expect(hudState.ordnance).toBe('chaff');
        }
        press(button('fire'));
      }
      await afterStep();
    };

    const seen = {
      victory: 0,
      defeat: 0,
      draw: 0,
      scoots: 0,
      shots: 0,
      overclocks: 0,
      chaff: 0,
      enemyClouds: 0,
      /** Turns the player began on Acoustic Fallback. */
      fallbackTurns: 0,
      emZones: 0,
      /** Matches that ended with the loser's Radar Truck still standing. */
      silencedWithTruck: 0,
    };
    /** Turns by the actions the player took, such as `move fire move`. */
    const turnShapes = new Map<string, number>();

    const playMatch = async (bot: PlaytestBot): Promise<void> => {
      const session = bot.start({
        side: 'north',
        rng: createRng(renderer.view.seed),
        windCompensation: 0.85,
      });
      checkLiveStep();
      while (renderer.view.matchOutcome === null) {
        const turn = renderer.view.turnNumber;
        expect(turn).toBeLessThan(150);
        const done: ActionCommand[] = [];
        if (hudState.radarStatus === 'fallback') seen.fallbackTurns += 1;
        const living = renderer.view.friendlyUnits.filter((u) => !u.destroyed).map((u) => u.id);
        expect(Object.keys(hudState.radarMasking ?? {})).toEqual(living);
        if (renderer.view.chaffClouds.some((c) => c.side === 'south')) seen.enemyClouds += 1;
        if (renderer.view.intel.originZones.some((z) => hasRadar(z.unitClass))) seen.emZones += 1;
        for (;;) {
          const command = session.nextCommand(renderer.view, done);
          if (command.type === 'end_turn') break;
          const unitBefore = renderer.view.friendlyUnits.find((u) => u.id === command.unitId)!;
          const pipsBefore = renderer.view.remainingCommandPips;
          await act(command);
          done.push(command);
          const unit = renderer.view.friendlyUnits.find((u) => u.id === command.unitId)!;
          const spent = pipsBefore - renderer.view.remainingCommandPips;
          if (command.type === 'fire') {
            seen.shots += 1;
            expect(spent).toBe(fireActionPipCost(unit.unitClass, command.ordnanceType));
            // The dock goes back to HE, so a second Chaff round is never fired by habit.
            expect(hudState.ordnance).toBe('he');
            if (command.ordnanceType) {
              seen.chaff += 1;
              expect(unit.remainingChaffRounds).toBe(unitBefore.remainingChaffRounds - 1);
              expect(renderer.view.chaffClouds.some((c) => c.side === 'north')).toBe(true);
            }
          } else if (command.type === 'reload') {
            expect(spent).toBe(1);
            expect([unitBefore.needsReload, unit.needsReload]).toEqual([true, false]);
          } else if (command.type === 'overclock_radar') {
            seen.overclocks += 1;
            expect(spent).toBe(1);
            expect(unit.overclocked).toBe(true);
          } else {
            seen.scoots += 1;
            expect(unit.position).not.toEqual(unitBefore.position);
            // No budget is bought when a turn starts, and a leg inside bought budget is free.
            if (done.length === 1) expect(spent).toBe(1);
            if (done.map((c) => c.type).join(' ') === 'move fire move') expect(spent).toBe(0);
          }
          if (renderer.view.matchOutcome !== null) return;
        }
        const shape = done.map((c) => c.type).join(' ');
        turnShapes.set(shape, (turnShapes.get(shape) ?? 0) + 1);
        press(button('end-turn'));
        if (hudState.confirmingEndTurn) press(button('end-turn'));
        await afterStep();
        if (renderer.view.matchOutcome === null) expect(renderer.view.turnNumber).toBe(turn + 1);
      }
    };

    const checkMatchEnd = (): void => {
      const outcome = renderer.view.matchOutcome!;
      const result =
        outcome.winner === null ? 'draw' : outcome.winner === 'north' ? 'victory' : 'defeat';
      seen[result] += 1;
      // Battery Silenced: every gun of a losing side is a visible wreck. Its Radar Truck may stand.
      for (const side of ['north', 'south'] as const) {
        if (side === outcome.winner) continue;
        const wrecks = renderer.view.destroyedWrecks.filter((w) => w.side === side);
        expect(wrecks.filter((w) => isArmed(w.unitClass))).toHaveLength(2);
        if (!wrecks.some((w) => hasRadar(w.unitClass))) seen.silencedWithTruck += 1;
      }
      const modal = find('[data-match-end-modal]');
      expect(modal.hidden).toBe(false);
      expect(modal.dataset.matchResult).toBe(result);
      expect(button('fire').disabled).toBe(true);
      expect(button('end-turn').disabled).toBe(true);
    };

    const checkReveal = (): void => {
      press(button('inspect-battlefield'));
      press(button('toggle-reveal'));
      expect(renderer.interaction.reveal?.enemyUnits).toHaveLength(3);
      const slider = find<HTMLInputElement>('[data-reveal-step-slider="true"]');
      const stepCount = liveEngine().getRevealedHistory()!.turns.length;
      expect(slider.max).toBe(String(stepCount));
      for (let step = 0; step <= stepCount; step += 1) {
        slider.value = String(step);
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        expect(renderer.interaction.reveal?.step?.stepIndex).toBe(step);
      }
      press(button('reveal-whole-match'));
      expect(renderer.interaction.reveal?.step ?? null).toBeNull();
      press(button('toggle-reveal'));
      expect(renderer.interaction.reveal ?? null).toBeNull();
      press(button('show-summary'));
      expect(find('[data-match-end-modal]').hidden).toBe(false);
    };

    const checkFreshMatch = (seed: number, difficulty: DifficultyPreset): void => {
      const { view, interaction } = renderer;
      expect(view.seed).toBe(seed);
      expect(hudState.difficulty).toBe(difficulty);
      expect(view.turnNumber).toBe(1);
      expect(view.matchOutcome).toBeNull();
      expect(view.friendlyUnits.map((u) => u.hp)).toEqual(view.friendlyUnits.map((u) => u.maxHp));
      expect(view.destroyedWrecks).toHaveLength(0);
      expect(view.intel.originZones).toHaveLength(0);
      expect(view.intel.impactContacts).toHaveLength(0);
      expect(view.chaffClouds).toHaveLength(0);
      expect(view.terrain.heights).toEqual(view.terrain.initialHeights);
      expect(interaction.reveal ?? null).toBeNull();
      expect(interaction.ghostArcPoints).toBeNull();
      expect(find('[data-match-end-modal]').hidden).toBe(true);
      expect(find('[data-match-start-modal]').hidden).toBe(true);
    };

    const startFromModal = (seed: number, difficulty: DifficultyPreset): void => {
      find<HTMLInputElement>('[data-match-start-seed]').value = String(seed);
      press(find(`[data-difficulty-option="${difficulty}"]`));
      press(button('start-match'));
    };

    for (const [index, { difficulty, bot, seeds }] of SOAK.entries()) {
      if (index > 0) press(button('change-difficulty'));
      startFromModal(seeds[0]!, difficulty);
      for (const [n, seed] of seeds.entries()) {
        if (n > 0) {
          nextSeed = seed;
          press(button('new-match'));
        }
        checkFreshMatch(seed, difficulty);
        await playMatch(bot);
        checkMatchEnd();
        checkReveal();
      }
    }

    // The seeds must keep covering what this test is for, whatever later rules do to them.
    expect(seen.victory).toBeGreaterThan(0);
    expect(seen.defeat).toBeGreaterThan(0);
    expect(seen.shots).toBeGreaterThan(20);
    expect(seen.scoots).toBeGreaterThan(20);
    expect(seen.overclocks).toBeGreaterThan(2);
    expect(seen.chaff).toBe(2);
    expect(seen.enemyClouds).toBeGreaterThan(0);
    expect(seen.fallbackTurns).toBeGreaterThan(0);
    expect(seen.emZones).toBeGreaterThan(0);
    expect(seen.silencedWithTruck).toBeGreaterThan(0);
    for (const shape of [
      'fire move',
      'fire move reload',
      'fire fire',
      'move fire move',
      'reload fire move',
      'move move move',
      'overclock_radar fire',
    ]) {
      expect(turnShapes.get(shape) ?? 0, `turns played as ${shape}`).toBeGreaterThan(0);
    }
    expect(consoleError.mock.calls).toEqual([]);
  }, 60_000);
});
