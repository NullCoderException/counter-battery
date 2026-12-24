// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type {
  CameraFocusTarget,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../../src/contracts/client';
import type {
  FactionView,
  OriginZonePlottedEvent,
  ResolutionTimeline,
} from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';

interface DeferredTimelineCall {
  readonly timeline: ResolutionTimeline;
  readonly onCue: (cue: PlaybackCue) => void;
  resolve(): void;
}

class StubDioramaRenderer implements DioramaRenderer {
  readonly syncCalls: Array<{ view: FactionView; interaction: InteractionState }> = [];
  readonly pendingTimelines: DeferredTimelineCall[] = [];
  readonly focusCalls: CameraFocusTarget[] = [];
  callbacks: RendererCallbacks | null = null;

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

  focusCamera(target: CameraFocusTarget): void {
    this.focusCalls.push(target);
  }

  cancelCinematic(): void {}
  dispose(): void {}
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('Counter-Battery Radar HUD pills, Enemy Intel click-to-focus & ?/H Hotkey Cheat-Sheet (#39)', () => {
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

  function setupApp(search: string): { stub: StubDioramaRenderer; hudRoot: HTMLDivElement } {
    dioramaRoot = document.createElement('div');
    hudRoot = document.createElement('div');
    document.body.append(dioramaRoot, hudRoot);
    const stub = new StubDioramaRenderer();
    app = bootstrapApp(dioramaRoot, hudRoot, { renderer: stub, search });
    return { stub, hudRoot };
  }

  it('displays Friendly card Lock Lvl 1/2/3 and Exposed -> Lock Reset ✓ pills (never Scoot Clear ✓) after firing and scooting past clearance', async () => {
    const { stub, hudRoot: root } = setupApp('?fixture=two-unit-battery');

    // Before firing: no Exposed or Lock Lvl pill
    expect(root.querySelector('[data-unit-lock="north-howitzer"]')).toBeNull();
    expect(root.querySelector('[data-unit-clearance="north-howitzer"]')).toBeNull();

    // Fire north-howitzer -> Lock Lvl 1 + Exposed, auto-enters Scoot mode
    const fireBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;
    fireBtn.click();
    await flushMicrotasks();
    stub.pendingTimelines.shift()!.resolve();
    await flushMicrotasks();

    const lockPill = root.querySelector<HTMLElement>('[data-unit-lock="north-howitzer"]')!;
    const clearancePill = root.querySelector<HTMLElement>('[data-unit-clearance="north-howitzer"]')!;
    expect(lockPill).not.toBeNull();
    expect(lockPill.textContent).toBe('Lock Lvl 1');
    expect(clearancePill.textContent).toBe('No Lock Reset');
    expect(clearancePill.dataset.unitLockStatus).toBe('exposed');
    expect(root.textContent).not.toContain('Scoot Clear');

    // Scoot 18m East (>= 15m clearance threshold) from (-26, -80) to (-8, -80)
    const unitPos = stub.syncCalls[stub.syncCalls.length - 1]!.view.friendlyUnits.find(
      (u) => u.id === 'north-howitzer',
    )!.position;
    stub.callbacks!.onTerrainClick(
      { x: unitPos.x + 18, y: 0, z: unitPos.z },
      { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false },
    );
    await flushMicrotasks();
    stub.pendingTimelines.shift()!.resolve();
    await flushMicrotasks();

    const clearedPill = root.querySelector<HTMLElement>('[data-unit-clearance="north-howitzer"]')!;
    expect(clearedPill.textContent).toBe('Lock Reset ✓');
    expect(clearedPill.dataset.unitLockStatus).toBe('reset');
    expect(root.textContent).not.toContain('Scoot Clear');
  });

  it('plots Origin Zone badges on Enemy Intel strip with click-to-focus, clears Deployment Zone on first contact, and emits radar contact toast', async () => {
    const { stub, hudRoot: root } = setupApp('?fixture=fog-of-war-incoming');

    // Turn 1 starts with Deploy Zone chip
    expect(root.querySelector('[data-intel-kind="deployment_zone"]')).not.toBeNull();

    // End turn (confirm hold fire) -> AI fires and plots Origin Zone
    const endTurnBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="end-turn"]')!;
    endTurnBtn.click();
    await flushMicrotasks();
    endTurnBtn.click();
    await flushMicrotasks();

    const aiCall = stub.pendingTimelines.shift()!;
    const ozEvt = aiCall.timeline.events.find(
      (e): e is OriginZonePlottedEvent => e.type === 'origin_zone_plotted',
    );
    expect(ozEvt).toBeDefined();

    // Emit origin_zone_plotted cue -> 1-line radar contact toast appears
    aiCall.onCue({
      type: 'origin_zone_plotted',
      timeSec: ozEvt!.timeSec,
      intel: ozEvt!.intel,
    });
    expect(root.querySelector('[data-hud-toasts="true"]')?.textContent).toContain('Radar Contact');

    aiCall.resolve();
    await flushMicrotasks();

    // Deployment Zone cleared; Origin Zone chip & Enemy slot age badge present and clickable
    expect(root.querySelector('[data-intel-kind="deployment_zone"]')).toBeNull();
    const ozChip = root.querySelector<HTMLButtonElement>(`[data-intel-focus="${ozEvt!.intel.id}"]`)!;
    expect(ozChip).not.toBeNull();
    expect(ozChip.dataset.intelKind).toBe('origin_zone');
    expect(ozChip.textContent).toContain(`L${ozEvt!.intel.lockLevel}`);
    expect(ozChip.textContent).toContain('Fresh');

    ozChip.click();
    expect(stub.focusCalls).toContainEqual({ kind: 'intel', intelId: ozEvt!.intel.id });
  });

  it('toggles on-demand ? / H Hotkey Cheat-Sheet with explicit cyan-ring disclaimer and ignores keys when HUD input is focused', () => {
    const { hudRoot: root } = setupApp('?fixture=counter-battery-radar');

    const overlay = root.querySelector<HTMLElement>('[data-hotkey-overlay="true"]')!;
    const triggerBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="toggle-hotkeys"]')!;
    expect(overlay.hidden).toBe(true);

    // Clicking ? button opens cheat-sheet
    triggerBtn.click();
    expect(overlay.hidden).toBe(false);

    // Lists core controls and explicitly clarifies Cyan ring marks Counter-Battery Lock reset, not Origin Zone escape
    const text = overlay.textContent ?? '';
    expect(text).toContain('RMB Drag');
    expect(text).toContain('Shift + LMB Drag');
    expect(text).toContain('A / D');
    expect(text).toContain('? / H');
    const ringNote = root.querySelector<HTMLElement>('[data-hotkey-ring-note="true"]')?.textContent ?? '';
    expect(ringNote).toContain('9 m Howitzer / 14 m MLRS');
    expect(ringNote).toContain('Counter-Battery Lock');
    expect(ringNote).toContain('Lock Reset ✓');
    expect(ringNote).toContain('Origin Zone');
    expect(ringNote.toLowerCase()).toContain('not guarantee escape');

    // Esc closes cheat-sheet
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(overlay.hidden).toBe(true);

    // Pressing H opens it, pressing ? closes it
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }));
    expect(overlay.hidden).toBe(false);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '?', bubbles: true }));
    expect(overlay.hidden).toBe(true);

    // Suppressed when numeric HUD input is focused
    const azInput = root.querySelector<HTMLInputElement>('[data-hud-input="azimuth"]')!;
    azInput.focus();
    azInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true }));
    expect(overlay.hidden).toBe(true);

    // Fixture loaded both Howitzer (L2 Aging) and MLRS (L3 Fresh) Origin Zones + Exposed Lock Lvl 2 friendly Howitzer
    expect(root.querySelector('[data-unit-lock="north-howitzer"]')?.textContent).toBe('Lock Lvl 2');
    expect(root.querySelector('[data-unit-clearance="north-howitzer"]')?.textContent).toBe('No Lock Reset');
    expect(root.querySelector('[data-intel-focus="oz-fixture-how"]')?.textContent).toContain('HOW · L2 · Aging');
    expect(root.querySelector('[data-intel-focus="oz-fixture-mlrs"]')?.textContent).toContain('MLRS · L3 · Fresh');
  });
});
