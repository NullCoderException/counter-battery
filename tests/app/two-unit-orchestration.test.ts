// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CameraFocusTarget,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import {
  UNIT_PROFILES,
  type FactionView,
  type MatchEngine,
  type ResolutionTimeline,
  type UnitDestroyedEvent,
} from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';
import { createMatch, sampleScootPath } from '../../src/sim';
import { findRuleset } from '../../scripts/balance/rulesets';
import { useRules } from '../support/rules';

interface DeferredTimelineCall {
  readonly timeline: ResolutionTimeline;
  readonly onCue: (cue: PlaybackCue) => void;
  resolve(): void;
}

class StubDioramaRenderer implements DioramaRenderer {
  callbacks: RendererCallbacks | null = null;
  readonly syncCalls: Array<{ view: FactionView; interaction: InteractionState }> = [];
  readonly pendingTimelines: DeferredTimelineCall[] = [];

  mount(_container: HTMLElement, _initialView: FactionView, callbacks: RendererCallbacks): void {
    this.callbacks = callbacks;
  }

  syncView(view: FactionView, interactionState: InteractionState): void {
    this.syncCalls.push({ view, interaction: interactionState });
  }

  playTimeline(timeline: ResolutionTimeline, onCue: (cue: PlaybackCue) => void): Promise<void> {
    return new Promise<void>((resolve) => {
      this.pendingTimelines.push({ timeline, onCue, resolve });
    });
  }

  focusCamera(_target: CameraFocusTarget): void {}
  cancelCinematic(): void {}
  dispose(): void {}
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function solveWindCompensatedFlatAimAt45(
  unitClass: 'howitzer' | 'mlrs',
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  wind: { readonly x: number; readonly z: number },
): { azimuthDeg: number; powerPct: number } {
  const profile = UNIT_PROFILES[unitClass];
  const ax = wind.x * profile.windSensitivity;
  const az = wind.z * profile.windSensitivity;
  const dx = toX - fromX;
  const dz = toZ - fromZ;

  let effDx = dx;
  let effDz = dz;
  let v = Math.sqrt(Math.hypot(dx, dz) * 20);
  for (let i = 0; i < 8; i += 1) {
    const t = (Math.SQRT2 * v) / 20;
    effDx = dx - 0.5 * ax * t * t;
    effDz = dz - 0.5 * az * t * t;
    v = Math.sqrt(Math.hypot(effDx, effDz) * 20);
  }
  const azimuthDeg = ((Math.atan2(effDx, -effDz) * 180) / Math.PI + 360) % 360;
  const powerPct =
    ((v - profile.minMuzzleSpeedMetersPerSec) /
      (profile.maxMuzzleSpeedMetersPerSec - profile.minMuzzleSpeedMetersPerSec)) *
    100;
  return { azimuthDeg, powerPct };
}

describe('Two-Unit Battery orchestration in jsdom (real sim + real HUD + stub renderer)', () => {
  let app: AppShellHandle | null = null;
  let dioramaRoot: HTMLDivElement | null = null;
  let hudRoot: HTMLDivElement | null = null;

  afterEach(() => {
    app?.dispose();
    app = null;
    dioramaRoot?.remove();
    hudRoot?.remove();
    dioramaRoot = null;
    hudRoot = null;
  });

  function setupApp(search = '?fixture=two-unit-battery', engine?: MatchEngine): {
    stub: StubDioramaRenderer;
    hudRoot: HTMLDivElement;
  } {
    dioramaRoot = document.createElement('div');
    hudRoot = document.createElement('div');
    document.body.append(dioramaRoot, hudRoot);
    const stub = new StubDioramaRenderer();
    app = bootstrapApp(dioramaRoot, hudRoot, { renderer: stub, search, ...(engine ? { engine } : {}) });
    return { stub, hudRoot };
  }

  function setInputValue(root: HTMLElement, field: 'azimuth' | 'elevation' | 'power', value: number): void {
    const input = root.querySelector<HTMLInputElement>(`[data-hud-input="${field}"]`)!;
    input.value = String(value);
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function drainTimelines(stub: StubDioramaRenderer): Promise<void> {
    await flushMicrotasks();
    while (stub.pendingTimelines.length > 0) {
      const next = stub.pendingTimelines.shift()!;
      for (const evt of next.timeline.events) {
        if (evt.type === 'unit_destroyed') {
          next.onCue({
            type: 'unit_destroyed',
            timeSec: evt.timeSec,
            wreck: (evt as UnitDestroyedEvent).wreck,
          });
        } else if (evt.type === 'turn_held_fire') {
          next.onCue({
            type: 'turn_held_fire',
            timeSec: evt.timeSec,
            durationSec: evt.durationSec,
            side: evt.side,
          });
        }
      }
      next.resolve();
      await flushMicrotasks();
    }
  }

  it('switches the selected Unit via card click, 3D hull click, and Tab (suppressed in inputs), then fires with both Units in one turn', async () => {
    const { stub, hudRoot: root } = setupApp();

    const howitzerCard = root.querySelector<HTMLButtonElement>('[data-unit-card="north-howitzer"]')!;
    const mlrsCard = root.querySelector<HTMLButtonElement>('[data-unit-card="north-mlrs"]')!;
    expect(howitzerCard).not.toBeNull();
    expect(mlrsCard).not.toBeNull();

    expect(root.querySelector('[data-unit-hp="north-howitzer"]')?.textContent).toBe('120 / 120 HP');
    expect(root.querySelector('[data-unit-hp="north-mlrs"]')?.textContent).toBe('85 / 85 HP');
    expect(howitzerCard.dataset.unitSelected).toBe('true');

    // 1. Card click switches preview to MLRS
    mlrsCard.click();
    expect(mlrsCard.dataset.unitSelected).toBe('true');
    expect(stub.syncCalls[stub.syncCalls.length - 1]!.interaction.selectedUnitId).toBe('north-mlrs');

    // 2. 3D hull click switches preview back to Howitzer
    stub.callbacks!.onUnitClick('north-howitzer');
    expect(howitzerCard.dataset.unitSelected).toBe('true');
    expect(stub.syncCalls[stub.syncCalls.length - 1]!.interaction.selectedUnitId).toBe('north-howitzer');

    // 3. Tab keypress switches preview to MLRS
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(mlrsCard.dataset.unitSelected).toBe('true');

    // 4. Tab inside a focused numeric input does NOT hijack selection
    const azInput = root.querySelector<HTMLInputElement>('[data-hud-input="azimuth"]')!;
    azInput.focus();
    azInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(mlrsCard.dataset.unitSelected).toBe('true');
    azInput.blur();

    // 5. Tab on past the Radar Truck back to the Howitzer, and Fire -> 1 of 3 Command Pips spent
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(
      root.querySelector<HTMLElement>('[data-unit-card="north-radar"]')!.dataset.unitSelected,
    ).toBe('true');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    expect(howitzerCard.dataset.unitSelected).toBe('true');

    const fireBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;
    fireBtn.click();
    await drainTimelines(stub);

    const pipMeter = root.querySelector<HTMLElement>('[data-hud-command-pips]')!;
    expect(howitzerCard.dataset.unitState).toBe('fired');
    expect(mlrsCard.dataset.unitState).toBe('ready');
    expect(pipMeter.dataset.pipsLeft).toBe('2');
    expect(root.querySelector('[data-hud-fire-status="true"]')?.textContent).toBe('FIRED');

    // 6. The other Unit is still ready: Fire + Fire spends the other two Pips
    mlrsCard.click();
    expect(root.querySelector('[data-hud-fire-status="true"]')?.textContent).toBe('READY');
    expect(fireBtn.disabled).toBe(false);
    fireBtn.click();
    await drainTimelines(stub);
    expect(mlrsCard.dataset.unitState).toBe('fired');
    expect(mlrsCard.textContent).toContain('Needs Reload · 1 ◆');
    expect(pipMeter.dataset.pipsLeft).toBe('0');
    expect(fireBtn.disabled).toBe(true);
  });

  it('shows one Battery Card and one enemy slot per roster Unit, names repeats, and Tabs through them all (#120)', () => {
    const { stub, hudRoot } = setupApp('?fixture=three-unit-battery');
    const texts = (selector: string) =>
      [...hudRoot.querySelectorAll(selector)].map((el) => el.textContent);
    expect(texts('.cb-unit-card__title')).toEqual(['Howitzer', 'MLRS', 'MLRS 2']);
    expect(texts('.cb-enemy-slot__name')).toEqual(['Howitzer', 'Howitzer 2', 'MLRS']);

    const selected = () => stub.syncCalls.at(-1)!.interaction.selectedUnitId;
    const visited = [selected()];
    for (let i = 0; i < 3; i += 1) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      visited.push(selected());
    }
    expect(visited).toEqual(['north-howitzer', 'north-mlrs', 'north-mlrs-2', 'north-howitzer']);
  });

  // Four direct hits with one exact shell each: the script is about the match end, not the guns.
  describe('under the rules before issue #135', () => {
    useRules(findRuleset('before-gun-balance').overrides);

    it('silences the opposing Battery to open the Match-End modal, toggles Inspect Battlefield / Show Summary pill, and starts a New Match', async () => {
      const engine = createMatch({ seed: 35, flatTerrain: true });
      const { stub, hudRoot: root } = setupApp('?fixture=two-unit-battery', engine);

      const fireBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;
      const endTurnBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="end-turn"]')!;
      const modal = root.querySelector<HTMLElement>('[data-match-end-modal="true"]')!;
      const showSummaryPill = root.querySelector<HTMLButtonElement>('[data-hud-action="show-summary"]')!;

      expect(modal.hidden).toBe(true);
      expect(showSummaryPill.hidden).toBe(true);

      const aimAndFireAtUnit = async (targetUnitId: string): Promise<void> => {
        const latestView = stub.syncCalls[stub.syncCalls.length - 1]!.view;
        const shooter = latestView.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
        const target = engine
          .getFactionView('south')
          .friendlyUnits.find((u) => u.id === targetUnitId)!;
        const solved = solveWindCompensatedFlatAimAt45(
          'howitzer',
          shooter.position.x,
          shooter.position.z,
          target.position.x,
          target.position.z,
          latestView.wind,
        );
        setInputValue(root, 'azimuth', solved.azimuthDeg);
        setInputValue(root, 'elevation', 45);
        setInputValue(root, 'power', solved.powerPct);
        fireBtn.click();
        await drainTimelines(stub);
      };

      // Post-fire Scoot (the HUD auto-enters Scoot mode after firing) so the AI's counter-battery reply
      // does not destroy the player's Howitzer before the Battery Silenced shot. Pick the first
      // reachable spot (per the cached ScootField) just past the lock-reset ring.
      const scootHowitzer = async (): Promise<void> => {
        const latest = stub.syncCalls[stub.syncCalls.length - 1]!;
        expect(latest.interaction.mode).toBe('scoot');
        const field = latest.interaction.scootField!;
        expect(field).not.toBeNull();
        const shooter = latest.view.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
        const dist = UNIT_PROFILES.howitzer.movementBudgetMeters - 1;
        const candidates = [270, 90, 0, 45, 135, 180, 225, 315].map((deg) => ({
          x: Math.round(shooter.position.x + dist * Math.sin((deg * Math.PI) / 180)),
          z: Math.round(shooter.position.z - dist * Math.cos((deg * Math.PI) / 180)),
        }));
        const dest = candidates.find((c) => sampleScootPath(field, c).valid)!;
        expect(dest).toBeDefined();
        stub.callbacks!.onTerrainClick(
          { x: dest.x, y: 0, z: dest.z },
          { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false },
        );
        await drainTimelines(stub);
        expect(
          stub.syncCalls[stub.syncCalls.length - 1]!.view.friendlyUnits.find(
            (u) => u.id === 'north-howitzer',
          )!.lockResetCleared,
        ).toBe(true);
      };

      // Turn 1: hit south-mlrs (70 -> 10 HP)
      await aimAndFireAtUnit('south-mlrs');
      await scootHowitzer();
      endTurnBtn.click();
      await drainTimelines(stub);

      // Turn 2: destroy south-mlrs at its current (post-Scoot) position (10 -> 0 HP -> wreck + destroyed toast!)
      await aimAndFireAtUnit('south-mlrs');
      expect(root.textContent).toContain('Enemy MLRS Destroyed!');
      await scootHowitzer();
      endTurnBtn.click();
      await drainTimelines(stub);

      // Turn 3: hit south-howitzer (100 -> 40 HP)
      await aimAndFireAtUnit('south-howitzer');
      await scootHowitzer();
      endTurnBtn.click();
      await drainTimelines(stub);

      // Turn 4: destroy south-howitzer -> Battery Silenced Victory!
      await aimAndFireAtUnit('south-howitzer');

      expect(modal.hidden).toBe(false);
      expect(modal.dataset.matchResult).toBe('victory');
      expect(root.querySelector('[data-match-end-title="true"]')?.textContent).toBe('Victory');
      expect(root.querySelector('[data-match-stat="turns"]')?.textContent).toBe('4');
      const finalView = stub.syncCalls[stub.syncCalls.length - 1]!.view;
      expect(root.querySelector('[data-match-stat="shots"]')?.textContent).toBe('4');
      expect(root.querySelector('[data-match-stat="hits"]')?.textContent).toBe('4');
      expect(root.querySelector('[data-match-stat="craters"]')?.textContent).toBe(
        String(finalView.matchOutcome!.stats.cratersCarved),
      );
      expect(finalView.matchOutcome!.stats.cratersCarved).toBeGreaterThanOrEqual(4);
      expect(root.querySelector('[data-match-stat="survivors"]')?.textContent).toContain('Howitzer (');
      expect(root.querySelector('[data-match-stat="survivors"]')?.textContent).toContain('MLRS (');
      const initialSeedText = root.querySelector('[data-match-stat="seed"]')?.textContent;
      expect(initialSeedText).toBeTruthy();

      // Inspect Battlefield hides modal and reveals Show Summary pill
      const inspectBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="inspect-battlefield"]')!;
      inspectBtn.click();
      expect(modal.hidden).toBe(true);
      expect(showSummaryPill.hidden).toBe(false);
      expect(stub.syncCalls[stub.syncCalls.length - 1]!.interaction.inspectingBattlefield).toBe(true);

      // Show Summary pill reopens modal
      showSummaryPill.click();
      expect(modal.hidden).toBe(false);
      expect(showSummaryPill.hidden).toBe(true);

      // New Match resets the game with a fresh seed and hides modal
      const newMatchBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="new-match"]')!;
      newMatchBtn.click();
      expect(modal.hidden).toBe(true);
      expect(showSummaryPill.hidden).toBe(true);
      expect(root.querySelector('[data-hud-status="true"]')?.textContent).toBe('Turn 1 · NORTH');
      const latestView = stub.syncCalls[stub.syncCalls.length - 1]!.view;
      expect(latestView.matchOutcome).toBeNull();
      expect(latestView.destroyedWrecks).toEqual([]);
      expect(String(latestView.seed)).not.toBe(initialSeedText);
    });
  });
});
