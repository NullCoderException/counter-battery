// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CameraFocusTarget,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import type { FactionView, ResolutionTimeline } from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';

class StubDioramaRenderer implements DioramaRenderer {
  readonly syncCalls: Array<{ view: FactionView; interaction: InteractionState }> = [];

  mount(_container: HTMLElement, _initialView: FactionView, _callbacks: RendererCallbacks): void {}
  syncView(view: FactionView, interactionState: InteractionState): void {
    this.syncCalls.push({ view, interaction: interactionState });
  }
  playTimeline(_timeline: ResolutionTimeline, _onCue: (cue: PlaybackCue) => void): Promise<void> {
    return Promise.resolve();
  }
  focusCamera(_target: CameraFocusTarget): void {}
  cancelCinematic(): void {}
  dispose(): void {}
}

describe('Match-Start difficulty selector & deterministic seed restart flow (#40 AC1)', () => {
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

  function setupDefaultApp(search = ''): { stub: StubDioramaRenderer; hudRoot: HTMLDivElement } {
    dioramaRoot = document.createElement('div');
    hudRoot = document.createElement('div');
    document.body.append(dioramaRoot, hudRoot);
    const stub = new StubDioramaRenderer();
    app = bootstrapApp(dioramaRoot, hudRoot, { renderer: stub, search });
    return { stub, hudRoot };
  }

  it('describes each difficulty in plain English, without sim numbers or rule-specific jargon (#109)', () => {
    const { hudRoot: root } = setupDefaultApp('');

    const descriptions = [...root.querySelectorAll('.cb-difficulty-card__desc')].map(
      (el) => el.textContent ?? '',
    );
    expect(new Set(descriptions).size).toBe(3);
    for (const description of descriptions) {
      expect(description).not.toBe('');
      expect(description).not.toMatch(/\d|[%±~]/);
      expect(description).not.toMatch(/wind solve|spread|probe|activation|reload|cooldown|howitzer|mlrs/i);
    }
  });

  it('opens Match-Start modal by default with Standard selected, lets player pick Recruit/Standard/Veteran + deterministic seed, and locks difficulty for the match', () => {
    const { stub, hudRoot: root } = setupDefaultApp('');

    const modal = root.querySelector<HTMLElement>('[data-match-start-modal="true"]')!;
    expect(modal).not.toBeNull();
    expect(modal.hidden).toBe(false);

    // Standard is selected by default
    const recruitBtn = root.querySelector<HTMLButtonElement>('[data-difficulty-option="recruit"]')!;
    const standardBtn = root.querySelector<HTMLButtonElement>('[data-difficulty-option="standard"]')!;
    const veteranBtn = root.querySelector<HTMLButtonElement>('[data-difficulty-option="veteran"]')!;
    expect(standardBtn.dataset.selected).toBe('true');
    expect(recruitBtn.dataset.selected).toBe('false');
    expect(veteranBtn.dataset.selected).toBe('false');

    // Select Veteran and enter deterministic seed
    veteranBtn.click();
    expect(veteranBtn.dataset.selected).toBe('true');
    expect(standardBtn.dataset.selected).toBe('false');

    const seedInput = root.querySelector<HTMLInputElement>('[data-match-start-seed="true"]')!;
    seedInput.value = '40404';

    const startBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="start-match"]')!;
    startBtn.click();

    // Modal closes and match starts with locked Veteran difficulty & exact deterministic seed
    expect(modal.hidden).toBe(true);
    const latestView = stub.syncCalls[stub.syncCalls.length - 1]!.view;
    expect(latestView.seed).toBe(40404);
    expect(latestView.turnNumber).toBe(1);
    expect(latestView.intel.deploymentZone).not.toBeNull();

    // Top-left locked difficulty badge displays AI: Veteran and can reopen Match-Start for a fresh match
    const diffPill = root.querySelector<HTMLButtonElement>('[data-hud-action="open-match-start"]')!;
    expect(diffPill.textContent).toBe('AI: Veteran');
    expect(diffPill.dataset.hudDifficulty).toBe('veteran');

    diffPill.click();
    expect(modal.hidden).toBe(false);

    // Switch to Recruit with a string seed and start fresh deterministic match
    recruitBtn.click();
    seedInput.value = 'iron-ridge';
    startBtn.click();

    expect(modal.hidden).toBe(true);
    const restartedView = stub.syncCalls[stub.syncCalls.length - 1]!.view;
    expect(diffPill.dataset.hudDifficulty).toBe('recruit');
    expect(diffPill.textContent).toBe('AI: Recruit');

    // Re-running with the exact same string seed produces identical battlefield heights & spawns
    diffPill.click();
    recruitBtn.click();
    seedInput.value = 'iron-ridge';
    startBtn.click();
    const replayView = stub.syncCalls[stub.syncCalls.length - 1]!.view;
    expect(replayView.seed).toBe(restartedView.seed);
    expect(replayView.friendlyUnits).toEqual(restartedView.friendlyUnits);
    expect(replayView.intel.deploymentZone).toEqual(restartedView.intel.deploymentZone);
  });
});
