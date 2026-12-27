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

class StubCameraRenderer implements DioramaRenderer {
  initialView: FactionView | null = null;
  latestInteraction: InteractionState | null = null;
  readonly focusCalls: CameraFocusTarget[] = [];
  cancelCount = 0;

  mount(_container: HTMLElement, initialView: FactionView, _callbacks: RendererCallbacks): void {
    this.initialView = initialView;
  }

  syncView(_view: FactionView, interactionState: InteractionState): void {
    this.latestInteraction = interactionState;
  }

  playTimeline(_timeline: ResolutionTimeline, _onCue: (cue: PlaybackCue) => void): Promise<void> {
    return Promise.resolve();
  }

  focusCamera(target: CameraFocusTarget): void {
    this.focusCalls.push(target);
  }

  cancelCinematic(): void {
    this.cancelCount += 1;
  }

  dispose(): void {}
}

describe('Sector Bookmarks HUD strip, 1/2/3 keyboard routing, and procedural seed/archetype fixtures (#33)', () => {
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

  function mountWithSearch(search: string): { stub: StubCameraRenderer; hudRoot: HTMLDivElement } {
    dioramaRoot = document.createElement('div');
    hudRoot = document.createElement('div');
    document.body.append(dioramaRoot, hudRoot);
    const stub = new StubCameraRenderer();
    app = bootstrapApp(dioramaRoot, hudRoot, {
      renderer: stub,
      search,
    });
    return { stub, hudRoot };
  }

  it('loads a procedural 3D battlefield by default and supports ?seed= and ?archetype= overrides', () => {
    const { stub } = mountWithSearch('?seed=valley-42&archetype=twin_ridges_valley');
    expect(stub.initialView).not.toBeNull();
    expect(stub.initialView!.archetype).toBe('twin_ridges_valley');
    expect(stub.initialView!.friendlyUnits).toHaveLength(3);
    expect(stub.initialView!.intel.deploymentZone).not.toBeNull();
    expect(stub.initialView!.intel.deploymentZone!.radiusMeters).toBe(60);
  });

  it('focuses Sector Bookmarks via top-strip HUD buttons and 1/2/3 keys while suppressing hotkeys in numeric inputs', () => {
    const { stub, hudRoot: root } = mountWithSearch('?seed=77&archetype=central_ridge_passes');

    const btn1 = root.querySelector<HTMLButtonElement>('[data-hud-bookmark="friendly"]');
    const btn2 = root.querySelector<HTMLButtonElement>('[data-hud-bookmark="valley"]');
    const btn3 = root.querySelector<HTMLButtonElement>('[data-hud-bookmark="target"]');
    expect(btn1).not.toBeNull();
    expect(btn2).not.toBeNull();
    expect(btn3).not.toBeNull();

    // Clicking HUD bookmark buttons triggers focusCamera
    btn1!.click();
    btn3!.click();
    btn2!.click();
    expect(stub.focusCalls).toEqual([
      { kind: 'bookmark', bookmark: 'friendly' },
      { kind: 'bookmark', bookmark: 'target' },
      { kind: 'bookmark', bookmark: 'valley' },
    ]);

    // Keyboard 1 / 2 / 3 hotkeys focus bookmarks and Escape cancels cinematic/transition
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(stub.focusCalls.slice(3)).toEqual([
      { kind: 'bookmark', bookmark: 'friendly' },
      { kind: 'bookmark', bookmark: 'target' },
      { kind: 'bookmark', bookmark: 'valley' },
    ]);
    expect(stub.cancelCount).toBe(1);

    // Numeric HUD input focus suppresses 1/2/3 keyboard bookmark routing
    const azInput = root.querySelector<HTMLInputElement>('[data-hud-input="azimuth"]')!;
    expect(azInput).not.toBeNull();
    azInput.focus();
    const countBefore = stub.focusCalls.length;
    azInput.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
    expect(stub.focusCalls.length).toBe(countBefore);
    azInput.blur();

    // Disposing app removes the global keydown listener
    app!.dispose();
    app = null;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }));
    expect(stub.focusCalls.length).toBe(countBefore);
  });

  it('points Turn-1 default aim toward the enemy Deployment Zone while preserving explicit fixture.initialAim overrides', () => {
    const { stub } = mountWithSearch('?seed=valley-42&archetype=twin_ridges_valley');
    const dz = stub.initialView!.intel.deploymentZone!;
    const landing = stub.latestInteraction!.aimPreview!.landingPoint!;
    expect(stub.latestInteraction!.draftAim.elevationDeg).toBe(45);
    // Rough-in aims roughly into the enemy Deployment Zone (well inside its 60 m radius).
    expect(Math.hypot(landing.x - dz.center.x, landing.z - dz.center.z)).toBeLessThan(20);

    app!.dispose();
    app = null;
    dioramaRoot?.remove();
    hudRoot?.remove();

    const crater = mountWithSearch('?fixture=walking-skeleton-crater');
    expect(crater.stub.latestInteraction!.draftAim).toEqual({
      azimuthDeg: 180,
      elevationDeg: 45,
      powerPct: 48,
    });
  });
});
