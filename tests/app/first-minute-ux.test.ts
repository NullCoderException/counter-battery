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
import { bootstrapApp, type AppShellHandle, type BootstrapAppOptions } from '../../src/app';
import { createCameraRig } from '../../src/render/camera-rig';
import { computeRelativeWindAngleDeg } from '../../src/ui/wind-compass';

const RAD_TO_DEG = 180 / Math.PI;

/** Mirrors the real renderer: the camera rig emits its yaw once, at mount, then only on change. */
class StubDioramaRenderer implements DioramaRenderer {
  callbacks: RendererCallbacks | null = null;
  readonly syncCalls: Array<{ view: FactionView; interaction: InteractionState }> = [];
  readonly focusCalls: CameraFocusTarget[] = [];
  constructor(private readonly mountYawRad: number) {}

  mount(_container: HTMLElement, _initialView: FactionView, callbacks: RendererCallbacks): void {
    this.callbacks = callbacks;
    callbacks.onCameraYawChange(this.mountYawRad);
  }
  syncView(view: FactionView, interactionState: InteractionState): void {
    this.syncCalls.push({ view, interaction: interactionState });
  }
  playTimeline(_timeline: ResolutionTimeline, _onCue: (cue: PlaybackCue) => void): Promise<void> {
    return Promise.resolve();
  }
  focusCamera(target: CameraFocusTarget): void {
    this.focusCalls.push(target);
  }
  cancelCinematic(): void {}
  dispose(): void {}
  get last(): { view: FactionView; interaction: InteractionState } {
    return this.syncCalls[this.syncCalls.length - 1]!;
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

const key = (k: string): void => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
};

describe('First-minute UX fixes (#56)', () => {
  const apps: AppShellHandle[] = [];
  const roots: HTMLElement[] = [];

  afterEach(() => {
    for (const a of apps.splice(0)) a.dispose();
    for (const r of roots.splice(0)) r.remove();
  });

  function boot(
    options: Omit<BootstrapAppOptions, 'renderer'> = {},
    mountYawRad = 0,
  ): { stub: StubDioramaRenderer; hud: HTMLElement } {
    const dioramaRoot = document.createElement('div');
    const hudRoot = document.createElement('div');
    document.body.append(dioramaRoot, hudRoot);
    roots.push(dioramaRoot, hudRoot);
    const stub = new StubDioramaRenderer(mountYawRad);
    apps.push(bootstrapApp(dioramaRoot, hudRoot, { renderer: stub, ...options }));
    return { stub, hud: hudRoot };
  }

  const startMatch = (hud: HTMLElement, seed = ''): void => {
    hud.querySelector<HTMLInputElement>('[data-match-start-seed="true"]')!.value = seed;
    hud.querySelector<HTMLButtonElement>('[data-hud-action="start-match"]')!.click();
  };

  describe('1. Turn 1 wind compass', () => {
    it('the real camera rig emits the default framing yaw (looking roughly south) on creation', () => {
      const yaws: number[] = [];
      const rig = createCameraRig(document.createElement('div'), 1280, 720, (y) => yaws.push(y));
      expect(yaws).toHaveLength(1);
      const bearing = ((yaws[0]! * RAD_TO_DEG) % 360 + 360) % 360;
      expect(bearing).toBeGreaterThan(135);
      expect(bearing).toBeLessThan(225);
      rig.dispose();
    });

    it('keeps the camera-relative compass after Start Match instead of resetting yaw to 0', () => {
      const yaw = Math.PI - 0.3; // camera looking ~163° (south-south-east)
      const { stub, hud } = boot({ search: '' }, yaw);
      const arrow = hud.querySelector<HTMLElement>('[data-wind-arrow="true"]')!;

      startMatch(hud, '');
      const wind = stub.last.view.wind;
      const expected = computeRelativeWindAngleDeg(wind.headingDeg, yaw);
      expect(Number(arrow.dataset.windRelativeDeg)).toBeCloseTo(expected, 1);
      // Before the fix the session reset to yaw 0, i.e. the raw world heading.
      expect(Math.abs(Number(arrow.dataset.windRelativeDeg) - wind.headingDeg)).toBeGreaterThan(1);
    });
  });

  describe('2. Blank seed', () => {
    it('Start Match with a blank seed picks a fresh random seed (not boot seed + 1)', () => {
      const seeds = [111111, 222222];
      const { stub, hud } = boot({ search: '', randomSeed: () => seeds.shift()! });
      const bootSeed = stub.last.view.seed;
      startMatch(hud, '');
      expect(stub.last.view.seed).toBe(111111);
      expect(stub.last.view.seed).not.toBe(bootSeed + 1);
      hud.querySelector<HTMLButtonElement>('[data-hud-action="open-match-start"]')!.click();
      startMatch(hud, '');
      expect(stub.last.view.seed).toBe(222222);
    });

    it('two fresh page loads with a blank seed produce different maps by default', () => {
      const a = boot({ search: '' });
      startMatch(a.hud, '');
      const b = boot({ search: '' });
      startMatch(b.hud, '');
      expect(a.stub.last.view.seed).not.toBe(b.stub.last.view.seed);
      expect(a.stub.last.view.terrain.heights).not.toEqual(b.stub.last.view.terrain.heights);
    });

    it('typed seeds and ?seed= stay deterministic', () => {
      const { stub, hud } = boot({ search: '', randomSeed: () => 999999 });
      startMatch(hud, '40404');
      expect(stub.last.view.seed).toBe(40404);
      const fromQuery = boot({ search: '?seed=777', randomSeed: () => 999999 });
      expect(fromQuery.stub.last.view.seed).toBe(777);
    });
  });

  describe('3. Bookmark highlight follows the keyboard', () => {
    it('pressing 1/2/3 moves the highlight; focusing intel clears it', () => {
      const { stub, hud } = boot({ search: '?seed=34' });
      const active = (): string[] =>
        Array.from(hud.querySelectorAll<HTMLElement>('[data-hud-bookmark]'))
          .filter((b) => b.dataset.active === 'true')
          .map((b) => b.dataset.hudBookmark!);
      expect(active()).toEqual(['valley']);
      key('1');
      expect(active()).toEqual(['friendly']);
      key('3');
      expect(active()).toEqual(['target']);
      key('2');
      expect(active()).toEqual(['valley']);
      expect(stub.focusCalls.map((f) => (f.kind === 'bookmark' ? f.bookmark : f.kind))).toEqual([
        'friendly',
        'target',
        'valley',
      ]);
      const deployChip = hud.querySelector<HTMLButtonElement>('[data-intel-kind="deployment_zone"]');
      expect(deployChip).not.toBeNull();
      deployChip!.click();
      expect(active()).toEqual([]);
    });
  });

  describe('6. Scoot hover readout', () => {
    it('does not show a stale "Unreachable" on entering Scoot, nor "Path 0 m" after a move', async () => {
      const { stub, hud } = boot({ search: '?fixture=two-unit-battery' });
      const readout = hud.querySelector<HTMLElement>('[data-hud-scoot-hover="true"]')!;
      const unit = stub.last.view.friendlyUnits.find((u) => u.id === 'player-howitzer')!;

      // Hover far away in Aim mode (would be unreachable in Scoot), then enter Scoot.
      stub.callbacks!.onTerrainHover({ x: unit.position.x + 90, y: 0, z: unit.position.z });
      key('m');
      expect(stub.last.interaction.mode).toBe('scoot');
      expect(stub.last.interaction.hoveredScootPath).toBeNull();
      expect(readout.dataset.state).toBe('idle');
      expect(readout.textContent).not.toContain('Unreachable');

      // Real hover then move: the destination must not linger as a "Path 0 m" sample.
      const dest = { x: unit.position.x + 10, y: 0, z: unit.position.z };
      stub.callbacks!.onTerrainHover(dest);
      expect(stub.last.interaction.hoveredScootPath?.valid).toBe(true);
      stub.callbacks!.onTerrainClick(dest, { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false });
      await settle();
      expect(stub.last.interaction.mode).toBe('scoot');
      expect(stub.last.interaction.hoveredScootPath).toBeNull();
      expect(readout.textContent).not.toMatch(/Path 0 m/);
      expect(readout.dataset.state).toBe('idle');
    });
  });
});
