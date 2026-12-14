import * as THREE from 'three';
import type {
  CameraFocusTarget,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../contracts/client';
import type {
  CraterPatch,
  DestroyedWreckView,
  FactionView,
  ResolutionTimeline,
  TerrainView,
} from '../contracts/sim';
import { createCameraRig, type CameraRigHandle } from './camera-rig';
import {
  createDeploymentZoneOverlay,
  type DeploymentZoneOverlayHandle,
} from './deployment-zone-overlay';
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
import { createUnitMesh, type UnitMeshHandle } from './unit-mesh';
import { createWreckMesh, type WreckMeshHandle } from './wreck-mesh';

export function buildDioramaRenderer(): DioramaRenderer {
  let scene: THREE.Scene | null = null;
  let webglRenderer: THREE.WebGLRenderer | null = null;
  let cameraRig: CameraRigHandle | null = null;
  let terrainMesh: TerrainMeshHandle | null = null;
  let deploymentZoneOverlay: DeploymentZoneOverlayHandle | null = null;
  let shellVisual: HowitzerShellHandle | null = null;
  let aimPreviewVisual: AimPreviewVisualHandle | null = null;
  let impactFlash: ImpactFlashHandle | null = null;
  let timelinePlayer: TimelinePlayer | null = null;
  const unitMeshes = new Map<string, UnitMeshHandle>();
  const wreckMeshes = new Map<string, WreckMeshHandle>();
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  let liveTerrain: TerrainView | null = null;
  let liveHeights: Float32Array | null = null;
  let cleanupPointerPicking: (() => void) | null = null;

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
      cameraRig?.tick(dtSec);
      for (const wreck of wreckMeshes.values()) {
        wreck.tick(dtSec);
      }

      if (webglRenderer && scene && cameraRig) {
        webglRenderer.render(scene, cameraRig.camera);
      }
      rafId = requestAnimationFrame(frame);
    };
    rafId = requestAnimationFrame(frame);
  };

  const cloneTerrainSnapshot = (terrain: TerrainView): void => {
    liveHeights = new Float32Array(terrain.heights);
    liveTerrain = {
      ...terrain,
      heights: liveHeights,
    };
  };

  const applyPatchToLiveTerrain = (patch: CraterPatch): void => {
    if (!liveTerrain || !liveHeights) return;
    const cols = liveTerrain.gridVertices;
    const { minIx, maxIx, minIz, maxIz } = patch.dirtyRect;
    const patchCols = maxIx - minIx + 1;
    for (let iz = minIz; iz <= maxIz; iz += 1) {
      const gridRow = iz * cols;
      const patchRow = (iz - minIz) * patchCols;
      for (let ix = minIx; ix <= maxIx; ix += 1) {
        liveHeights[gridRow + ix] = patch.heights[patchRow + (ix - minIx)] ?? 0;
      }
    }
    for (const handle of unitMeshes.values()) {
      handle.settleOnTerrain(liveTerrain);
    }
    for (const wreck of wreckMeshes.values()) {
      wreck.settleOnTerrain(liveTerrain);
    }
  };

  const upsertWreckMesh = (wreck: DestroyedWreckView): void => {
    if (!scene) return;
    let handle = wreckMeshes.get(wreck.id);
    if (!handle) {
      handle = createWreckMesh(wreck, liveTerrain);
      wreckMeshes.set(wreck.id, handle);
      scene.add(handle.group);
    } else {
      handle.update(wreck, liveTerrain);
    }
    const livingUnit = unitMeshes.get(wreck.id);
    if (livingUnit) {
      livingUnit.group.visible = false;
    }
  };

  const syncWreckMeshes = (view: FactionView): void => {
    if (!scene) return;
    const seenIds = new Set<string>();
    for (const wreck of view.destroyedWrecks) {
      seenIds.add(wreck.id);
      upsertWreckMesh(wreck);
    }
    for (const [id, handle] of wreckMeshes.entries()) {
      if (!seenIds.has(id)) {
        scene.remove(handle.group);
        handle.dispose();
        wreckMeshes.delete(id);
      }
    }
  };

  const syncUnitMeshes = (view: FactionView, interactionState: InteractionState | null): void => {
    if (!scene) return;
    const seenIds = new Set<string>();
    for (const unit of view.friendlyUnits) {
      seenIds.add(unit.id);
      let handle = unitMeshes.get(unit.id);
      if (handle && handle.unitClass !== unit.unitClass) {
        scene.remove(handle.group);
        handle.dispose();
        unitMeshes.delete(unit.id);
        handle = undefined;
      }
      if (!handle) {
        handle = createUnitMesh(unit.id, unit.unitClass);
        unitMeshes.set(unit.id, handle);
        scene.add(handle.group);
      }
      const isSelected = interactionState?.selectedUnitId === unit.id;
      const isStandby =
        view.activatedUnitId !== null && view.activatedUnitId !== unit.id && !unit.destroyed;
      const aim = isSelected ? interactionState.draftAim : null;
      handle.update(unit, aim, isSelected, isStandby, liveTerrain ?? view.terrain);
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

      terrainMesh = createTerrainMesh(initialView.terrain);
      scene.add(terrainMesh.group);

      deploymentZoneOverlay = createDeploymentZoneOverlay();
      scene.add(deploymentZoneOverlay.group);

      cameraRig = createCameraRig(
        webglRenderer.domElement,
        width,
        height,
        callbacks.onCameraYawChange,
        {
          isOffDiorama: (clientX, clientY) => {
            if (!webglRenderer || !cameraRig || !terrainMesh) return false;
            const rect = webglRenderer.domElement.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return false;
            pointerNdc.set(
              ((clientX - rect.left) / rect.width) * 2 - 1,
              -((clientY - rect.top) / rect.height) * 2 + 1,
            );
            raycaster.setFromCamera(pointerNdc, cameraRig.camera);
            return raycaster.intersectObject(terrainMesh.mesh, false).length === 0;
          },
        },
      );
      cameraRig.syncFromView(initialView);
      terrainMesh.setDeploymentZone(initialView.intel.deploymentZone);
      deploymentZoneOverlay.sync(initialView.intel.deploymentZone, initialView.terrain);

      shellVisual = createHowitzerShellMesh();
      scene.add(shellVisual.group);

      aimPreviewVisual = createAimPreviewVisual();
      scene.add(aimPreviewVisual.group);

      impactFlash = createImpactFlashVisual();
      scene.add(impactFlash.group);

      cloneTerrainSnapshot(initialView.terrain);

      timelinePlayer = createTimelinePlayer({
        onShellPose: (pos, vel) => shellVisual?.setPose(pos, vel),
        onShellVisibility: (visible) => shellVisual?.setVisible(visible),
        onApplyCraterPatch: (patch) => {
          terrainMesh?.applyCraterPatch(patch);
          applyPatchToLiveTerrain(patch);
        },
        onImpactEffect: (pos) => impactFlash?.trigger(pos),
        onUnitDestroyed: (wreck) => upsertWreckMesh(wreck),
      });

      syncUnitMeshes(initialView, null);
      syncWreckMeshes(initialView);

      // 3D hull click raycasting for friendly Unit preview switching
      let downX = 0;
      let downY = 0;
      let trackingLeftClick = false;
      const domEl = webglRenderer.domElement;

      const onPointerDown = (event: PointerEvent): void => {
        if (event.button === 0 && !event.altKey) {
          trackingLeftClick = true;
          downX = event.clientX;
          downY = event.clientY;
        }
      };

      const onPointerUp = (event: PointerEvent): void => {
        if (!trackingLeftClick || event.button !== 0 || !cameraRig) return;
        trackingLeftClick = false;
        if (Math.hypot(event.clientX - downX, event.clientY - downY) > 6) return;

        const rect = domEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNdc, cameraRig.camera);

        const visibleUnitGroups: THREE.Object3D[] = [];
        for (const handle of unitMeshes.values()) {
          if (handle.group.visible) {
            visibleUnitGroups.push(handle.group);
          }
        }
        const hits = raycaster.intersectObjects(visibleUnitGroups, true);
        const firstHit = hits[0];
        if (firstHit) {
          let cursor: THREE.Object3D | null = firstHit.object;
          while (cursor) {
            if (typeof cursor.userData.unitId === 'string') {
              callbacks.onUnitClick(cursor.userData.unitId);
              return;
            }
            cursor = cursor.parent;
          }
        }
      };

      domEl.addEventListener('pointerdown', onPointerDown);
      domEl.addEventListener('pointerup', onPointerUp);
      cleanupPointerPicking = () => {
        domEl.removeEventListener('pointerdown', onPointerDown);
        domEl.removeEventListener('pointerup', onPointerUp);
      };

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(handleResize);
        resizeObserver.observe(container);
      }
      window.addEventListener('resize', handleResize);

      startLoop();
    },

    syncView(view: FactionView, interactionState: InteractionState): void {
      cloneTerrainSnapshot(view.terrain);
      terrainMesh?.syncFromTerrainView(view.terrain);
      terrainMesh?.setDeploymentZone(view.intel.deploymentZone);
      deploymentZoneOverlay?.sync(view.intel.deploymentZone, view.terrain);
      cameraRig?.syncFromView(view);
      syncUnitMeshes(view, interactionState);
      syncWreckMeshes(view);
      const showPreview =
        interactionState.playbackPhase === 'idle' &&
        interactionState.mode === 'aim' &&
        view.matchOutcome === null;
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
      cameraRig?.cancelTransition();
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

      cleanupPointerPicking?.();
      cleanupPointerPicking = null;

      for (const handle of unitMeshes.values()) {
        handle.dispose();
      }
      unitMeshes.clear();

      for (const handle of wreckMeshes.values()) {
        handle.dispose();
      }
      wreckMeshes.clear();
      liveTerrain = null;
      liveHeights = null;

      terrainMesh?.dispose();
      terrainMesh = null;
      deploymentZoneOverlay?.dispose();
      deploymentZoneOverlay = null;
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
