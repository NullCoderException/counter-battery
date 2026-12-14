import * as THREE from 'three';
import type {
  CameraFocusTarget,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../contracts/client';
import type { FactionView, ResolutionTimeline } from '../contracts/sim';
import { createCameraRig, type CameraRigHandle } from './camera-rig';
import {
  createAimPreviewVisual,
  createHowitzerShellMesh,
  createImpactFlashVisual,
  type AimPreviewVisualHandle,
  type HowitzerShellHandle,
  type ImpactFlashHandle,
} from './projectile-mesh';
import { createTerrainMesh, type TerrainMeshHandle } from './terrain-mesh';
import { createTimelinePlayer, type TimelinePlayer } from './timeline-player';
import { createHowitzerMesh, type HowitzerMeshHandle } from './unit-mesh';

export function buildDioramaRenderer(): DioramaRenderer {
  let scene: THREE.Scene | null = null;
  let webglRenderer: THREE.WebGLRenderer | null = null;
  let cameraRig: CameraRigHandle | null = null;
  let terrainMesh: TerrainMeshHandle | null = null;
  let shellVisual: HowitzerShellHandle | null = null;
  let aimPreviewVisual: AimPreviewVisualHandle | null = null;
  let impactFlash: ImpactFlashHandle | null = null;
  let timelinePlayer: TimelinePlayer | null = null;
  const unitMeshes = new Map<string, HowitzerMeshHandle>();

  let hostContainer: HTMLElement | null = null;
  let rafId: number | null = null;
  let lastFrameMs = 0;
  let resizeObserver: ResizeObserver | null = null;

  const handleResize = (): void => {
    if (!hostContainer || !webglRenderer || !cameraRig) return;
    const width = Math.max(1, hostContainer.clientWidth);
    const height = Math.max(1, hostContainer.clientHeight);
    webglRenderer.setSize(width, height, false);
    cameraRig.resize(width, height);
  };

  const startLoop = (): void => {
    lastFrameMs = performance.now();
    const frame = (nowMs: number): void => {
      const dtSec = Math.max(0, Math.min((nowMs - lastFrameMs) / 1000, 0.1));
      lastFrameMs = nowMs;

      timelinePlayer?.tick(dtSec);
      impactFlash?.tick(dtSec);

      if (webglRenderer && scene && cameraRig) {
        webglRenderer.render(scene, cameraRig.camera);
      }
      rafId = requestAnimationFrame(frame);
    };
    rafId = requestAnimationFrame(frame);
  };

  const syncUnitMeshes = (view: FactionView, interactionState: InteractionState | null): void => {
    if (!scene) return;
    const seenIds = new Set<string>();
    for (const unit of view.friendlyUnits) {
      seenIds.add(unit.id);
      let handle = unitMeshes.get(unit.id);
      if (!handle) {
        handle = createHowitzerMesh(unit.id);
        unitMeshes.set(unit.id, handle);
        scene.add(handle.group);
      }
      const isSelected = interactionState?.selectedUnitId === unit.id;
      const aim = isSelected ? interactionState.draftAim : null;
      handle.update(unit, aim, isSelected);
    }

    for (const [id, handle] of unitMeshes.entries()) {
      if (!seenIds.has(id)) {
        scene.remove(handle.group);
        handle.dispose();
        unitMeshes.delete(id);
      }
    }
  };

  return {
    mount(container: HTMLElement, initialView: FactionView, callbacks: RendererCallbacks): void {
      hostContainer = container;
      scene = new THREE.Scene();
      scene.name = 'counter-battery-diorama';
      scene.background = new THREE.Color('#131b26');

      const width = Math.max(1, container.clientWidth || window.innerWidth || 1280);
      const height = Math.max(1, container.clientHeight || window.innerHeight || 720);

      webglRenderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
      webglRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      webglRenderer.setSize(width, height, false);
      webglRenderer.shadowMap.enabled = true;
      webglRenderer.shadowMap.type = THREE.PCFShadowMap;
      webglRenderer.domElement.style.width = '100%';
      webglRenderer.domElement.style.height = '100%';
      webglRenderer.domElement.style.display = 'block';
      container.appendChild(webglRenderer.domElement);

      // Lighting suited for flat-shaded tabletop diorama readability
      const hemiLight = new THREE.HemisphereLight('#d8e6f5', '#2a332b', 0.85);
      scene.add(hemiLight);

      const sunLight = new THREE.DirectionalLight('#fff6e5', 1.45);
      sunLight.position.set(110, 175, -80);
      sunLight.castShadow = true;
      sunLight.shadow.mapSize.set(2048, 2048);
      sunLight.shadow.camera.near = 20;
      sunLight.shadow.camera.far = 480;
      const shadowExtent = 160;
      sunLight.shadow.camera.left = -shadowExtent;
      sunLight.shadow.camera.right = shadowExtent;
      sunLight.shadow.camera.top = shadowExtent;
      sunLight.shadow.camera.bottom = -shadowExtent;
      sunLight.shadow.bias = -0.0005;
      scene.add(sunLight);

      cameraRig = createCameraRig(
        webglRenderer.domElement,
        width,
        height,
        callbacks.onCameraYawChange,
      );

      terrainMesh = createTerrainMesh(initialView.terrain);
      scene.add(terrainMesh.group);

      shellVisual = createHowitzerShellMesh();
      scene.add(shellVisual.group);

      aimPreviewVisual = createAimPreviewVisual();
      scene.add(aimPreviewVisual.group);

      impactFlash = createImpactFlashVisual();
      scene.add(impactFlash.group);

      timelinePlayer = createTimelinePlayer({
        onShellPose: (pos, vel) => shellVisual?.setPose(pos, vel),
        onShellVisibility: (visible) => shellVisual?.setVisible(visible),
        onApplyCraterPatch: (patch) => terrainMesh?.applyCraterPatch(patch),
        onImpactEffect: (pos) => impactFlash?.trigger(pos),
      });

      syncUnitMeshes(initialView, null);

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(handleResize);
        resizeObserver.observe(container);
      }
      window.addEventListener('resize', handleResize);

      startLoop();
    },

    syncView(view: FactionView, interactionState: InteractionState): void {
      terrainMesh?.syncFromTerrainView(view.terrain);
      syncUnitMeshes(view, interactionState);
      const showPreview =
        interactionState.playbackPhase === 'idle' && interactionState.mode === 'aim';
      aimPreviewVisual?.update(interactionState.aimPreview, showPreview);
    },

    playTimeline(timeline: ResolutionTimeline, onCue: (cue: PlaybackCue) => void): Promise<void> {
      if (!timelinePlayer) {
        return Promise.resolve();
      }
      aimPreviewVisual?.update(null, false);
      return timelinePlayer.play(timeline, onCue);
    },

    focusCamera(target: CameraFocusTarget): void {
      cameraRig?.focus(target);
    },

    cancelCinematic(): void {
      // Phase 1 cinematic camera override hook.
    },

    dispose(): void {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      window.removeEventListener('resize', handleResize);
      resizeObserver?.disconnect();
      resizeObserver = null;

      timelinePlayer?.cancel();
      timelinePlayer = null;

      for (const handle of unitMeshes.values()) {
        handle.dispose();
      }
      unitMeshes.clear();

      terrainMesh?.dispose();
      terrainMesh = null;
      shellVisual?.dispose();
      shellVisual = null;
      aimPreviewVisual?.dispose();
      aimPreviewVisual = null;
      impactFlash?.dispose();
      impactFlash = null;

      cameraRig?.dispose();
      cameraRig = null;

      if (webglRenderer) {
        webglRenderer.domElement.remove();
        webglRenderer.dispose();
        webglRenderer = null;
      }

      scene?.clear();
      scene = null;
      hostContainer = null;
    },
  };
}
