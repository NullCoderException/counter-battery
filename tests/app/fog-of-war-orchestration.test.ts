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
  type ImpactContactPlottedEvent,
  type MaskedProjectileLaunchedEvent,
  type MatchEngine,
  type ResolutionTimeline,
  type UnitDestroyedEvent,
} from '../../src/contracts/sim';
import { bootstrapApp, type AppShellHandle } from '../../src/app';
import { createMatch } from '../../src/sim';

interface DeferredTimelineCall {
  readonly timeline: ResolutionTimeline;
  readonly onCue: (cue: PlaybackCue) => void;
  resolve(): void;
}

class StubDioramaRenderer implements DioramaRenderer {
  readonly syncCalls: Array<{ view: FactionView; interaction: InteractionState }> = [];
  readonly pendingTimelines: DeferredTimelineCall[] = [];
  readonly focusCalls: CameraFocusTarget[] = [];

  mount(_container: HTMLElement, _initialView: FactionView, _callbacks: RendererCallbacks): void {}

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

describe('Fog of War, Impact Contacts, Enemy Intel strip & incoming-fire HUD orchestration (#38)', () => {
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

  function setupApp(search: string, engine?: MatchEngine): { stub: StubDioramaRenderer; hudRoot: HTMLDivElement } {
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

  it('triggers qualitative Impact Contact toast via onCue (never exact enemy damage), updates Enemy Battery & Intel strip with click-to-focus, and clears contact on Destroyed reveal', async () => {
    const engine = createMatch({ seed: 35, flatTerrain: true });
    const { stub, hudRoot: root } = setupApp('?fixture=two-unit-battery', engine);

    const fireBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;
    const endTurnBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="end-turn"]')!;

    // Splash hit 6 m from hidden south-howitzer at (26, 80) -> Heavy Splash Impact Contact (no exact enemy damage in HUD!)
    const view1 = stub.syncCalls[stub.syncCalls.length - 1]!.view;
    const shooter = view1.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    const splashAim = solveWindCompensatedFlatAimAt45(
      'howitzer',
      shooter.position.x,
      shooter.position.z,
      20,
      80,
      view1.wind,
    );
    setInputValue(root, 'azimuth', splashAim.azimuthDeg);
    setInputValue(root, 'elevation', 45);
    setInputValue(root, 'power', splashAim.powerPct);

    fireBtn.click();
    await flushMicrotasks();

    const shotCall = stub.pendingTimelines.shift()!;
    const plotted = shotCall.timeline.events.find(
      (e): e is ImpactContactPlottedEvent => e.type === 'impact_contact_plotted',
    );
    expect(plotted).toBeDefined();
    expect(plotted!.intel.hitBand).toBe('heavy');

    // Emit onCue -> 1-line qualitative toast appears immediately
    shotCall.onCue({
      type: 'impact_contact',
      timeSec: plotted!.timeSec,
      intel: plotted!.intel,
    });
    const toasts = root.querySelector<HTMLElement>('[data-hud-toasts="true"]')!;
    expect(toasts.textContent).toContain('Heavy Splash');
    // ADR-0001: NO exact numeric enemy damage in toast or Intel strip!
    expect(toasts.textContent).not.toMatch(/-\d+\s*HP/i);

    shotCall.resolve();
    await flushMicrotasks();

    // Enemy Battery strip shows Hidden + clickable Impact Contact chip
    const enemyHowSlot = root.querySelector<HTMLButtonElement>('[data-enemy-unit="south-howitzer"]')!;
    expect(enemyHowSlot.dataset.enemyVisibility).toBe('hidden');
    const contactChip = root.querySelector<HTMLButtonElement>(`[data-intel-focus="${plotted!.intel.id}"]`)!;
    expect(contactChip).not.toBeNull();
    expect(contactChip.textContent).toContain('HEAVY');

    // Click-to-focus routes to renderer.focusCamera({ kind: 'intel', intelId })
    contactChip.click();
    expect(stub.focusCalls).toContainEqual({ kind: 'intel', intelId: plotted!.intel.id });

    // End turn and step to Turn 2, then deal lethal damage to south-howitzer -> Destroyed slot + contact cleared!
    endTurnBtn.click(); // Leave 1 ◆ unspent?
    endTurnBtn.click();
    await flushMicrotasks();
    while (stub.pendingTimelines.length > 0) {
      stub.pendingTimelines.shift()!.resolve();
      await flushMicrotasks();
    }

    // Direct hit on south-howitzer at its live (post-Scoot) position finishes off remaining HP
    const fireDirectAtAiHowitzer = async () => {
      const v = stub.syncCalls[stub.syncCalls.length - 1]!.view;
      const u = v.friendlyUnits.find((item) => item.id === 'north-howitzer')!;
      const aiHow = engine.getFactionView('south').friendlyUnits.find((item) => item.id === 'south-howitzer')!;
      const solved = solveWindCompensatedFlatAimAt45(
        'howitzer',
        u.position.x,
        u.position.z,
        aiHow.position.x,
        aiHow.position.z,
        v.wind,
      );
      setInputValue(root, 'azimuth', solved.azimuthDeg);
      setInputValue(root, 'elevation', 45);
      setInputValue(root, 'power', solved.powerPct);
      fireBtn.click();
      await flushMicrotasks();
      const call = stub.pendingTimelines.shift()!;
      for (const evt of call.timeline.events) {
        if (evt.type === 'unit_destroyed') {
          call.onCue({ type: 'unit_destroyed', timeSec: evt.timeSec, wreck: (evt as UnitDestroyedEvent).wreck });
        }
      }
      call.resolve();
      await flushMicrotasks();
    };

    await fireDirectAtAiHowitzer();
    if (root.querySelector<HTMLButtonElement>('[data-enemy-unit="south-howitzer"]')?.dataset.enemyVisibility !== 'destroyed') {
      endTurnBtn.click(); // Leave 1 ◆ unspent?
      endTurnBtn.click();
      await flushMicrotasks();
      while (stub.pendingTimelines.length > 0) {
        stub.pendingTimelines.shift()!.resolve();
        await flushMicrotasks();
      }
      await fireDirectAtAiHowitzer();
    }

    const destroyedSlot = root.querySelector<HTMLButtonElement>('[data-enemy-unit="south-howitzer"]')!;
    expect(destroyedSlot.dataset.enemyVisibility).toBe('destroyed');
    expect(root.querySelector(`[data-intel-focus="${plotted!.intel.id}"]`)).toBeNull();
    destroyedSlot.click();
    expect(stub.focusCalls).toContainEqual({ kind: 'intel', intelId: 'south-howitzer' });
  });

  it('transitions Enemy Turn -> Incoming Fire! status pill via onCue on masked incoming fire and surfaces exact numeric HP deltas for friendly damage taken', async () => {
    const { stub, hudRoot: root } = setupApp('?fixture=fog-of-war-incoming');

    const endTurnBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="end-turn"]')!;
    const bottomRow = root.querySelector<HTMLElement>('[data-hud-bottom="true"]')!;
    const pill = root.querySelector<HTMLElement>('[data-hud-playback-pill="true"]')!;

    // Confirm hold fire on Turn 1 to trigger AI's masked incoming fire turn
    endTurnBtn.click();
    await flushMicrotasks();
    endTurnBtn.click();
    await flushMicrotasks();

    // Bottom docks collapsed showing ADR-0001-safe "Enemy Turn" pill during pre-fire beat
    expect(bottomRow.dataset.playbackActive).toBe('true');
    expect(pill.hidden).toBe(false);
    expect(pill.textContent).toBe('Enemy Turn');

    expect(stub.pendingTimelines.length).toBeGreaterThanOrEqual(1);
    const aiCall = stub.pendingTimelines.shift()!;
    const maskedLaunch = aiCall.timeline.events.find(
      (e): e is MaskedProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
    );
    expect(maskedLaunch).toBeDefined();

    // When renderer reaches visibleFromTimeSec and emits incoming_visible cue -> pill flips to "Incoming Fire!"
    aiCall.onCue({
      type: 'incoming_visible',
      timeSec: maskedLaunch!.visibleFromTimeSec,
      unitClass: maskedLaunch!.unitClass,
    });
    expect(pill.textContent).toBe('Incoming Fire!');
    expect(root.querySelector('[data-hud-toasts="true"]')?.textContent).toContain('Incoming Fire!');

    aiCall.resolve();
    await flushMicrotasks();

    // Exact numeric HP delta toast appears for friendly damage taken (when player unit is hit)
    // Verify via self-damage friendly fire shot right in front of north-howitzer on Turn 2!
    const view2 = stub.syncCalls[stub.syncCalls.length - 1]!.view;
    const how = view2.friendlyUnits.find((u) => u.id === 'north-howitzer')!;
    const preHp = how.hp;
    // Shoot nearly straight up (80° elevation, 0% power -> lands ~6 m away -> friendly Splash!)
    setInputValue(root, 'azimuth', 180);
    setInputValue(root, 'elevation', 80);
    setInputValue(root, 'power', 0);
    root.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!.click();
    await flushMicrotasks();
    const selfShot = stub.pendingTimelines.shift()!;
    selfShot.resolve();
    await flushMicrotasks();

    const postView = stub.syncCalls[stub.syncCalls.length - 1]!.view;
    const postHp = postView.friendlyUnits.find((u) => u.id === 'north-howitzer')!.hp;
    const dmg = preHp - postHp;
    expect(dmg).toBeGreaterThan(0);
    // Exact numeric HP delta appears both in toast AND friendly battery card
    expect(root.querySelector('[data-hud-toasts="true"]')?.textContent).toContain(`-${dmg} HP`);
    expect(root.querySelector('[data-unit-hp="north-howitzer"]')?.textContent).toBe(`${postHp} / 100 HP`);
  });

  it('loads the ?fixture=fog-of-war-contacts real-browser verification route with coalesced MLRS Impact Contacts and Hidden enemy slots', () => {
    const { stub, hudRoot: root } = setupApp('?fixture=fog-of-war-contacts');
    expect(app!.fixtureName).toBe('fog-of-war-contacts');

    const latestView = stub.syncCalls[stub.syncCalls.length - 1]!.view;
    expect(latestView.opposingUnits.every((u) => u.visibility === 'hidden')).toBe(true);
    expect(latestView.intel.impactContacts.length).toBeGreaterThanOrEqual(4);

    // Top-right Intel strip displays coalesced MLRS cluster chip + isolated contact
    const intelFeed = root.querySelector<HTMLElement>('[data-hud-intel-feed="true"]')!;
    expect(intelFeed.textContent).toContain('Hidden');
    expect(intelFeed.textContent).toContain('×3 · HEAVY');
    expect(intelFeed.textContent).toContain('DIRECT');
  });

  it('ADVERSARIAL HUD/DOM LEAK CHECK: mounted HUD DOM and Intel strip NEVER expose living opposing Unit coordinates, HP, cooldowns, launch origins, muzzle flashes, or exact enemy damage numbers', async () => {
    const { stub, hudRoot: root } = setupApp('?fixture=fog-of-war-incoming');

    const fireBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="fire"]')!;
    const endTurnBtn = root.querySelector<HTMLButtonElement>('[data-hud-action="end-turn"]')!;

    const assertCleanHudDom = (stage: string): void => {
      const intelFeed = root.querySelector<HTMLElement>('[data-hud-intel-feed="true"]')!;
      const intelHtml = intelFeed.innerHTML;
      const fullHtml = root.innerHTML;

      // Enemy Battery & Intel strip never shows enemy HP, cooldowns, muzzle flash, or exact numeric enemy damage
      expect(intelHtml, `${stage}: leaked HP in intel strip`).not.toMatch(/\b\d+\s*\/\s*\d+\s*HP\b/i);
      expect(intelHtml, `${stage}: leaked rack state in intel strip`).not.toMatch(/reload|rack/i);
      expect(intelHtml, `${stage}: leaked numeric enemy damage in intel strip`).not.toMatch(/-\d+\s*HP/i);
      expect(fullHtml, `${stage}: leaked muzzleFlash`).not.toContain('muzzleFlash');
      expect(fullHtml, `${stage}: leaked affectedUnitIds`).not.toContain('affectedUnitIds');

      // Verify rendered enemy slots expose ONLY visibility ('hidden' or 'destroyed')
      const slots = Array.from(root.querySelectorAll<HTMLElement>('[data-enemy-unit]'));
      expect(slots.length).toBe(2);
      for (const slot of slots) {
        expect(['hidden', 'destroyed']).toContain(slot.dataset.enemyVisibility);
        expect(Object.keys(slot.dataset).sort()).toEqual([
          'enemyClass',
          'enemyUnit',
          'enemyVisibility',
        ]);
      }
    };

    assertCleanHudDom('initial mount');

    // Fire player MLRS salvo
    root.querySelector<HTMLButtonElement>('[data-unit-card="north-mlrs"]')!.click();
    fireBtn.click();
    await flushMicrotasks();
    const salvoCall = stub.pendingTimelines.shift()!;
    for (const evt of salvoCall.timeline.events) {
      if (evt.type === 'impact_contact_plotted') {
        salvoCall.onCue({ type: 'impact_contact', timeSec: evt.timeSec, intel: evt.intel });
      }
    }
    assertCleanHudDom('during MLRS salvo flight');
    salvoCall.resolve();
    await flushMicrotasks();
    assertCleanHudDom('post MLRS salvo');

    // End turn and play incoming AI fire
    endTurnBtn.click(); // Leave 1 ◆ unspent?
    endTurnBtn.click();
    await flushMicrotasks();
    const aiCall = stub.pendingTimelines.shift()!;
    const masked = aiCall.timeline.events.find(
      (e): e is MaskedProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
    );
    if (masked) {
      aiCall.onCue({
        type: 'incoming_visible',
        timeSec: masked.visibleFromTimeSec,
        unitClass: masked.unitClass,
      });
    }
    assertCleanHudDom('during incoming AI fire');
    aiCall.resolve();
    await flushMicrotasks();
    assertCleanHudDom('post incoming AI fire');
  });
});
