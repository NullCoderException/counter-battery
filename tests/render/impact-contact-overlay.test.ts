// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { PlaybackCue } from '../../src/contracts/client';
import type {
  ImpactContactIntel,
  ImpactContactPlottedEvent,
  MaskedProjectileLaunchedEvent,
  ProjectileImpactedEvent,
  ResolutionTimeline,
  TerrainView,
} from '../../src/contracts/sim';
import { createCameraRig } from '../../src/render/camera-rig';
import {
  buildIncomingPullbackPose,
  coalesceImpactContactBadges,
  createImpactContactOverlay,
  IMPACT_CONTACT_COALESCE_RADIUS_METERS,
} from '../../src/render/impact-contact-overlay';
import { createShotCameraController, type CameraSphericalPose } from '../../src/render/shot-camera';
import { createTimelinePlayer, type ActiveProjectileFrame } from '../../src/render/timeline-player';
import { createAiCommander, createMatch } from '../../src/sim';

function makeContact(
  id: string,
  x: number,
  z: number,
  hitBand: ImpactContactIntel['hitBand'],
  ageTurns = 0,
): ImpactContactIntel {
  return {
    id,
    position: { x, y: 0, z },
    hitBand,
    ageTurns,
    freshness: ageTurns === 0 ? 'fresh' : ageTurns <= 2 ? 'aging' : 'stale',
    createdOnTurn: 1,
  };
}

function makeFlatTerrain(): TerrainView {
  return createMatch({ seed: 38, flatTerrain: true }).getFactionView('north').terrain;
}

describe('Impact Contact overlay, < 10 m MLRS badge coalescing, terminal-masked playback & incoming camera (#38)', () => {
  it('coalesces overlapping < 10 m MLRS badges into a single summary badge at the highest-band crater while keeping every individual ground blast ring', () => {
    expect(IMPACT_CONTACT_COALESCE_RADIUS_METERS).toBe(10);

    // 3 MLRS hits within < 10 m: LIGHT at (0, 0), HEAVY at (4, 2), LIGHT at (7, -1)
    // plus an isolated LIGHT at (25, 0) and exact 10.0 m boundary pair at (-40, 0) and (-30, 0)
    const contacts: ImpactContactIntel[] = [
      makeContact('ic-1', 0, 0, 'light', 0),
      makeContact('ic-2', 4, 2, 'heavy', 0),
      makeContact('ic-3', 7, -1, 'light', 0),
      makeContact('ic-4', 25, 0, 'light', 1),
      makeContact('ic-5', -40, 0, 'direct', 0),
      makeContact('ic-6', -30, 0, 'light', 0), // exactly 10.0 m from ic-5 -> MUST NOT coalesce
    ];

    const badges = coalesceImpactContactBadges(contacts);
    expect(badges).toHaveLength(4);

    // Cluster 1: ic-1, ic-2, ic-3 coalesced at highest-band crater ic-2 (HEAVY) -> "×3 · HEAVY"
    const mlrsCluster = badges.find((b) => b.anchorId === 'ic-2');
    expect(mlrsCluster).toBeDefined();
    expect(mlrsCluster!.count).toBe(3);
    expect(mlrsCluster!.highestBand).toBe('heavy');
    expect(mlrsCluster!.label).toBe('×3 · HEAVY');
    expect(mlrsCluster!.position).toEqual({ x: 4, y: 0, z: 2 });
    expect([...mlrsCluster!.contactIds].sort()).toEqual(['ic-1', 'ic-2', 'ic-3']);

    // Isolated contact -> "LIGHT"
    const isolated = badges.find((b) => b.anchorId === 'ic-4');
    expect(isolated).toBeDefined();
    expect(isolated!.count).toBe(1);
    expect(isolated!.label).toBe('LIGHT');

    // Exact 10.0 m boundary stays 2 separate badges ("DIRECT" and "LIGHT")
    const boundaryA = badges.find((b) => b.anchorId === 'ic-5');
    const boundaryB = badges.find((b) => b.anchorId === 'ic-6');
    expect(boundaryA?.count).toBe(1);
    expect(boundaryA?.label).toBe('DIRECT');
    expect(boundaryB?.count).toBe(1);
    expect(boundaryB?.label).toBe('LIGHT');

    // Overlay renders ALL 6 individual ground blast rings while rendering only 4 coalesced floating badges
    const terrain = makeFlatTerrain();
    const overlay = createImpactContactOverlay();
    overlay.sync(contacts, terrain);
    expect(overlay.getRingCount()).toBe(6);
    expect(overlay.getBadgeCount()).toBe(4);

    // Clearing ic-1..ic-3 removes those 3 rings and collapses badge count to 3
    overlay.clearContactsByIds(['ic-1', 'ic-2', 'ic-3'], terrain);
    expect(overlay.getRingCount()).toBe(3);
    expect(overlay.getBadgeCount()).toBe(3);

    // Adding a live contact right at (-37, 0) (< 10 m from ic-5 DIRECT) adds 1 ground ring and coalesces into "×2 · DIRECT"
    overlay.addLiveContact(makeContact('ic-7', -37, 0, 'heavy', 0), terrain);
    expect(overlay.getRingCount()).toBe(4);
    expect(overlay.getBadgeCount()).toBe(3);
    expect(overlay.getCoalescedBadges().find((b) => b.anchorId === 'ic-5')?.label).toBe('×2 · DIRECT');

    overlay.dispose();
  });

  it('withholds masked incoming projectiles until visibleFromTimeSec, fires incoming_visible / impact_contact / unit_destroyed cues at exact timestamps', async () => {
    const engine = createMatch({ seed: 38, archetype: 'central_ridge_passes' });
    // Recruit never fires Chaff, which brings no `incoming_visible` cue (#107).
    const southAi = createAiCommander({ side: 'south', seed: 38, difficulty: 'recruit' });
    engine.dispatch('north', { type: 'end_turn' });
    southAi.playTurn(engine);
    const aiTimeline = engine.getIncomingTimeline('north')!;

    const maskedLaunch = aiTimeline.events.find(
      (e): e is MaskedProjectileLaunchedEvent =>
        e.type === 'projectile_launched' && e.visibility === 'masked_incoming',
    );
    expect(maskedLaunch).toBeDefined();

    const framesAtTimes: Array<{ t: number; frames: readonly ActiveProjectileFrame[] }> = [];
    const cues: PlaybackCue[] = [];
    const impacts: number[] = [];

    const player = createTimelinePlayer({
      onShellPose: () => {},
      onShellVisibility: () => {},
      onProjectilesFrame: (frames, elapsed) => {
        framesAtTimes.push({ t: elapsed, frames: [...frames] });
      },
      onApplyCraterPatch: () => {},
      onImpactEffect: () => {
        impacts.push(1);
      },
    });

    const done = player.play(aiTimeline, (cue) => cues.push(cue));

    // During pre-fire beat (t < visibleFromTimeSec): ZERO projectile frames, NO incoming_visible cue yet
    for (let i = 0; i < 6; i += 1) {
      player.tick(0.1);
    }
    expect(framesAtTimes.every((entry) => entry.frames.length === 0)).toBe(true);
    expect(cues.some((c) => c.type === 'incoming_visible')).toBe(false);

    // Advance past visibleFromTimeSec -> incoming_visible cue fires and projectile descends!
    for (let i = 0; i < 4; i += 1) {
      player.tick(0.1);
    }
    expect(cues.filter((c) => c.type === 'incoming_visible')).toHaveLength(1);
    const visibleFrames = framesAtTimes.flatMap((entry) => entry.frames);
    expect(visibleFrames.length).toBeGreaterThan(0);
    expect(visibleFrames.every((f) => f.velocity.y < 0)).toBe(true);

    // Finish playback
    for (let i = 0; i < 40 && player.isPlaying(); i += 1) {
      player.tick(0.1);
    }
    await done;
    expect(impacts.length).toBeGreaterThanOrEqual(1);

    // Verify impact_contact cue fires on a synthetic player timeline with ImpactContactPlottedEvent
    const contact: ImpactContactIntel = makeContact('ic-cue-1', 10, 40, 'heavy', 0);
    const contactTimeline: ResolutionTimeline = {
      viewerSide: 'north',
      durationSec: 0.5,
      events: [
        {
          type: 'projectile_impacted',
          timeSec: 0.5,
          projectileId: 'p-1',
          shooterSide: 'north',
          ordnanceType: 'howitzer_shell_155mm',
          position: { x: 10, y: 0, z: 40 },
          outOfBounds: false,
          craterPatch: null,
          friendlyDamage: [],
        } satisfies ProjectileImpactedEvent,
        {
          type: 'impact_contact_plotted',
          timeSec: 0.5,
          intel: contact,
        } satisfies ImpactContactPlottedEvent,
      ],
    };

    const contactCues: PlaybackCue[] = [];
    const plottedContacts: ImpactContactIntel[] = [];
    const player2 = createTimelinePlayer({
      onShellPose: () => {},
      onShellVisibility: () => {},
      onApplyCraterPatch: () => {},
      onImpactEffect: () => {},
      onImpactContactPlotted: (ic) => plottedContacts.push(ic),
    });

    const done2 = player2.play(contactTimeline, (cue) => contactCues.push(cue));
    player2.tick(0.1);
    player2.tick(0.1);
    expect(contactCues).toHaveLength(0);
    for (let i = 0; i < 4; i += 1) {
      player2.tick(0.1);
    }
    await done2;
    expect(plottedContacts).toEqual([contact]);
    // The impact itself also cues (#77); the Impact Contact cue follows it in the same frame.
    expect(contactCues.map((c) => c.type)).toEqual(['projectile_impacted', 'impact_contact']);
    expect(contactCues[1]).toEqual({ type: 'impact_contact', timeSec: 0.5, intel: contact });
  });

  it('frames masked incoming fire with tabletop pull-back camera, returns to pre-fire pose, and yields to manual override', () => {
    const engine = createMatch({ seed: 38, archetype: 'central_ridge_passes' });
    const southAi = createAiCommander({ side: 'south', seed: 38 });
    engine.dispatch('north', { type: 'end_turn' });
    southAi.playTurn(engine);
    const aiTimeline = engine.getIncomingTimeline('north')!;

    const preFirePose: CameraSphericalPose = {
      target: { x: -20, y: 6, z: -70 },
      radius: 110,
      theta: Math.PI - 0.25,
      phi: 0.88,
    };

    const pullbackPose = buildIncomingPullbackPose(aiTimeline, preFirePose);
    expect(pullbackPose).not.toBeNull();
    // Pulls back to tabletop overview distance (>= 220 m) while staying on player's tabletop side
    expect(pullbackPose!.radius).toBeGreaterThanOrEqual(220);
    expect(pullbackPose!.phi).toBeGreaterThan(0.65);
    expect(pullbackPose!.phi).toBeLessThan(1.05);

    const controller = createShotCameraController();
    expect(controller.startIncomingFire(aiTimeline, preFirePose)).toBe(true);
    expect(controller.isActive()).toBe(true);
    const sample = controller.sample(0.5);
    expect(sample).not.toBeNull();
    expect(sample!.stage).toBe('incoming_pullback');
    expect(sample!.pose.radius).toBeGreaterThanOrEqual(220);

    // Smooth return when not overridden
    expect(controller.finishAndGetReturnPose()).toEqual(preFirePose);

    // Manual override cancels return
    expect(controller.startIncomingFire(aiTimeline, preFirePose)).toBe(true);
    controller.overrideToManual();
    expect(controller.isActive()).toBe(false);
    expect(controller.finishAndGetReturnPose()).toBeNull();
  });

  it('focuses camera directly on Impact Contacts and Destroyed opposing wrecks via focus(intel)', () => {
    const base = createMatch({ seed: 38, flatTerrain: true });
    const view = base.getFactionView('north');
    const viewWithIntelAndWreck = {
      ...view,
      destroyedWrecks: [
        {
          id: 'south-mlrs',
          side: 'south' as const,
          unitClass: 'mlrs' as const,
          position: { x: -26, y: 0, z: 68 },
          destroyedOnTurn: 2,
        },
      ],
      intel: {
        ...view.intel,
        impactContacts: [makeContact('ic-focus-1', 18, 54, 'direct', 0)],
      },
    };

    const el = document.createElement('div');
    document.body.appendChild(el);
    const rig = createCameraRig(el, 1280, 720, () => {});
    rig.syncFromView(viewWithIntelAndWreck);

    rig.focus({ kind: 'intel', intelId: 'ic-focus-1' });
    for (let i = 0; i < 60; i += 1) rig.tick(0.1);
    expect(rig.getPose().target.x).toBeCloseTo(18, 1);
    expect(rig.getPose().target.z).toBeCloseTo(54, 1);

    // Focusing a Destroyed opposing slot by ID pans to its permanent wreck
    rig.focus({ kind: 'intel', intelId: 'south-mlrs' });
    for (let i = 0; i < 60; i += 1) rig.tick(0.1);
    expect(rig.getPose().target.x).toBeCloseTo(-26, 1);
    expect(rig.getPose().target.z).toBeCloseTo(68, 1);

    rig.dispose();
    el.remove();
  });
});
