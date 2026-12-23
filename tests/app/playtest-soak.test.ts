// @vitest-environment jsdom
/**
 * Full-match soak test (issue #121): a scripted bot plays complete matches through the real
 * coordinator, HUD, MatchEngine and Fair AI. Only the renderer is a stand-in, and it resolves
 * every timeline at once. After every step the HUD must be usable and nothing the app hands to
 * the renderer or the HUD may give away a hidden enemy Unit (ADR-0001).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRng } from '../../scripts/balance/rng';
import { makeProfile, type ActionCommand } from '../../scripts/balance/bots';
import { bootstrapApp, type AppShellHandle } from '../../src/app';
import type {
  DioramaRenderer,
  HudState,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import type {
  DifficultyPreset,
  FactionView,
  MatchEngine,
  ResolutionTimeline,
  Vec2,
} from '../../src/contracts/sim';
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
        return e.visibility === 'masked_incoming'
          ? [{ type: 'incoming_visible', timeSec, unitClass: e.unitClass }]
          : [];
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

/** Each entry is set up in the Match-Start modal; its later seeds follow through New Match. */
const SOAK: readonly { readonly difficulty: DifficultyPreset; readonly seeds: readonly number[] }[] = [
  { difficulty: 'recruit', seeds: [2, 3] },
  { difficulty: 'veteran', seeds: [5] },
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
      const ready =
        !selected!.fireActionSpent &&
        selected!.reloadCooldownTurns === 0 &&
        (view.activatedUnitId === null || view.activatedUnitId === selected!.id);
      expect(button('fire').disabled).toBe(!ready);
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
      } else {
        if (hudState.mode !== 'aim') press(find('[data-hud-mode-btn="aim"]'));
        setAim('azimuth', command.aim.azimuthDeg);
        setAim('elevation', command.aim.elevationDeg);
        setAim('power', command.aim.powerPct);
        press(button('fire'));
      }
      await afterStep();
    };

    const seen = { victory: 0, defeat: 0, draw: 0, scoots: 0, shots: 0 };

    const playMatch = async (): Promise<void> => {
      const session = makeProfile('always', true).bot.start({
        side: 'north',
        rng: createRng(renderer.view.seed),
        windCompensation: 0.85,
      });
      checkLiveStep();
      while (renderer.view.matchOutcome === null) {
        const turn = renderer.view.turnNumber;
        expect(turn).toBeLessThan(150);
        const done: ActionCommand[] = [];
        for (;;) {
          const command = session.nextCommand(renderer.view, done);
          if (command.type === 'end_turn') break;
          const budget = renderer.view.friendlyUnits.map((u) => u.remainingBudgetMeters);
          await act(command);
          done.push(command);
          if (command.type === 'fire') seen.shots += 1;
          else {
            seen.scoots += 1;
            expect(renderer.view.friendlyUnits.map((u) => u.remainingBudgetMeters)).not.toEqual(budget);
          }
          if (renderer.view.matchOutcome !== null) return;
        }
        press(button('end-turn'));
        if (hudState.confirmingHoldFire) press(button('end-turn'));
        await afterStep();
        if (renderer.view.matchOutcome === null) expect(renderer.view.turnNumber).toBe(turn + 1);
      }
    };

    const checkMatchEnd = (): void => {
      const outcome = renderer.view.matchOutcome!;
      const result =
        outcome.winner === null ? 'draw' : outcome.winner === 'north' ? 'victory' : 'defeat';
      seen[result] += 1;
      // Battery Annihilation: every Unit of a losing side is a visible wreck.
      for (const side of ['north', 'south'] as const) {
        if (side === outcome.winner) continue;
        expect(renderer.view.destroyedWrecks.filter((w) => w.side === side)).toHaveLength(2);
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
      expect(renderer.interaction.reveal?.enemyUnits).toHaveLength(2);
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

    for (const [index, { difficulty, seeds }] of SOAK.entries()) {
      if (index > 0) press(button('change-difficulty'));
      startFromModal(seeds[0]!, difficulty);
      for (const [n, seed] of seeds.entries()) {
        if (n > 0) {
          nextSeed = seed;
          press(button('new-match'));
        }
        checkFreshMatch(seed, difficulty);
        await playMatch();
        checkMatchEnd();
        checkReveal();
      }
    }

    // The seeds must keep covering what this test is for, whatever later rules do to them.
    expect(seen.victory).toBeGreaterThan(0);
    expect(seen.defeat).toBeGreaterThan(0);
    expect(seen.shots).toBeGreaterThan(20);
    expect(seen.scoots).toBeGreaterThan(20);
    expect(consoleError.mock.calls).toEqual([]);
  }, 30_000);
});
