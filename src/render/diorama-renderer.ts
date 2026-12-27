import * as THREE from 'three';
import {
  DEFAULT_CLIENT_SETTINGS,
  type CameraFocusTarget,
  type ClientSettings,
  type DioramaRenderer,
  type InteractionState,
  type MapPin,
  type PlaybackCue,
  type PointerModifiers,
  type RendererCallbacks,
} from '../contracts/client';
import {
  BALLISTICS_CONFIG,
  isChaff,
  type CraterPatch,
  type DestroyedWreckView,
  type FactionView,
  type ResolutionTimeline,
  type TerrainView,
  type Vec3,
} from '../contracts/sim';
import { createCameraRig, type CameraRigHandle } from './camera-rig';
import {
  createDeploymentZoneOverlay,
  type DeploymentZoneOverlayHandle,
} from './deployment-zone-overlay';
import {
  createImpactContactOverlay,
  type ImpactContactOverlayHandle,
} from './impact-contact-overlay';
import { createMapPinOverlay, type MapPinOverlayHandle } from './map-pin-overlay';
import {
  createOriginZoneOverlay,
  type OriginZoneOverlayHandle,
} from './origin-zone-overlay';
import {
  createChaffCloudOverlay,
  type ChaffCloudOverlayHandle,
} from './chaff-cloud-overlay';
import { createCameraShake, type CameraShakeHandle } from './camera-shake';
import {
  createShockwaveRings,
  emitImpactParticles,
  IMPACT_PARTICLE_POOL_CAPACITY,
  type ShockwaveRingsHandle,
} from './impact-effects';
import { createLaunchEffects, type LaunchEffectsHandle } from './launch-effects';
import { createParticlePool, type ParticlePoolHandle } from './particle-pool';
import {
  createRimLight,
  createWarTableBackdropTexture,
  excludeFromToneMapping,
  LOOK_TONE_MAPPING,
  LOOK_TONE_MAPPING_EXPOSURE,
} from './look';
import {
  applyLightingMood,
  lightingMoodForSeed,
  type LightingMood,
  type MoodLights,
} from './lighting-mood';
import { createRevealOverlay, type RevealOverlayHandle } from './reveal-overlay';
import { createProjectileVisual, type ProjectileVisualHandle } from './projectile-mesh';
import { createShotCameraController, type ShotCameraController } from './shot-camera';
import { createScootOverlay, type ScootOverlayHandle } from './scoot-overlay';
import { createTerrainMesh, type TerrainMeshHandle } from './terrain-mesh';
import {
  createTimelinePlayer,
  type ActiveProjectileFrame,
  type TimelinePlayer,
} from './timeline-player';
import { createTrajectoryOverlay, type TrajectoryOverlayHandle } from './trajectory-overlay';
import {
  createUnitLifeEffects,
  isDamageSmoking,
  type UnitLifeEffectsHandle,
} from './unit-life-effects';
import { createUnitMesh, TURRET_SLEW_SEC, type UnitMeshHandle } from './unit-mesh';
import { createWindStreaks, type WindStreaksHandle } from './wind-streaks';
import { createWreckMesh, type WreckMeshHandle } from './wreck-mesh';

export function buildDioramaRenderer(): DioramaRenderer {
  let scene: THREE.Scene | null = null;
  let webglRenderer: THREE.WebGLRenderer | null = null;
  let cameraRig: CameraRigHandle | null = null;
  let terrainMesh: TerrainMeshHandle | null = null;
  let deploymentZoneOverlay: DeploymentZoneOverlayHandle | null = null;
  let originZoneOverlay: OriginZoneOverlayHandle | null = null;
  let impactContactOverlay: ImpactContactOverlayHandle | null = null;
  let revealOverlay: RevealOverlayHandle | null = null;
  let chaffCloudOverlay: ChaffCloudOverlayHandle | null = null;
  let mapPinOverlay: MapPinOverlayHandle | null = null;
  let lastSyncedMapPins: readonly MapPin[] | undefined = undefined;
  let liveOriginZones: FactionView['intel']['originZones'] = [];
  let projectileGroup: THREE.Group | null = null;
  const projectileVisuals = new Map<string, ProjectileVisualHandle>();
  const activeProjectileIds = new Set<string>();
  let shotCamera: ShotCameraController | null = null;
  let playbackElapsedSec = 0;
  let trajectoryOverlay: TrajectoryOverlayHandle | null = null;
  let scootOverlay: ScootOverlayHandle | null = null;
  let windStreaks: WindStreaksHandle | null = null;
  let shockwaveRings: ShockwaveRingsHandle | null = null;
  const cameraShake: CameraShakeHandle = createCameraShake();
  let particlePool: ParticlePoolHandle | null = null;
  let launchEffects: LaunchEffectsHandle | null = null;
  let unitLifeEffects: UnitLifeEffectsHandle | null = null;
  /** Friendly Units below half HP (issue #84). Enemy Units never enter this set (ADR-0001). */
  const smokingUnitIds = new Set<string>();
  let clientSettings: ClientSettings = DEFAULT_CLIENT_SETTINGS;
  let backdropTexture: THREE.Texture | null = null;
  let moodLights: MoodLights | null = null;
  let activeMood: LightingMood | null = null;
  let timelinePlayer: TimelinePlayer | null = null;
  const unitMeshes = new Map<string, UnitMeshHandle>();
  const wreckMeshes = new Map<string, WreckMeshHandle>();
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  let liveTerrain: TerrainView | null = null;
  let liveHeights: Float32Array | null = null;

  let hostContainer: HTMLElement | null = null;
  let rafId: number | null = null;
  let lastFrameMs = 0;
  let resizeObserver: ResizeObserver | null = null;
  let disposePointerAim: (() => void) | null = null;
  let latestView: FactionView | null = null;
  let latestInteraction: InteractionState | null = null;
  /** Set when playback mutates live terrain/intel/meshes, forcing the next syncView to be a full one. */
  let liveStateDirty = false;

  /**
   * Keeps intel and tactical overlay colours exact under tone mapping (#62). Overlays build
   * some materials lazily (live contacts, zone badges), so this runs once per frame before the
   * draw; it walks a few dozen objects and only touches materials not yet opted out.
   */
  const protectOverlayColors = (): void => {
    for (const overlay of [
      deploymentZoneOverlay,
      originZoneOverlay,
      impactContactOverlay,
      mapPinOverlay,
      scootOverlay,
      trajectoryOverlay,
      revealOverlay,
    ]) {
      if (overlay) excludeFromToneMapping(overlay.group);
    }
  };

  /**
   * Lighting Mood (#86): a pure function of the match seed, so it only changes when a New Match
   * brings a new seed. Lights are retuned in place and the old backdrop texture is disposed.
   */
  const applyMoodForSeed = (seed: number): void => {
    const mood = lightingMoodForSeed(seed);
    if (mood === activeMood || !scene || !webglRenderer || !moodLights) return;
    activeMood = mood;
    applyLightingMood(moodLights, mood);
    backdropTexture?.dispose();
    backdropTexture = createWarTableBackdropTexture(mood);
    scene.background = backdropTexture;
    webglRenderer.setClearColor(mood.backdropBase);
    hostContainer?.setAttribute('data-lighting-mood', mood.id);
  };

  /** Reduced motion keeps today's behaviour: the turret snaps to the drafted aim. */
  const turretSlewSec = (): number => (clientSettings.reducedMotion ? 0 : TURRET_SLEW_SEC);

  const handleResize = (): void => {
    if (!hostContainer || !webglRenderer || !cameraRig) return;
    const width = Math.max(1, hostContainer.clientWidth);
    const height = Math.max(1, hostContainer.clientHeight);
    webglRenderer.setSize(width, height, false);
    cameraRig.resize(width, height);
    particlePool?.setViewport(webglRenderer.domElement.height, cameraRig.camera.fov);
  };

  const startLoop = (): void => {
    lastFrameMs = performance.now();
    const frame = (nowMs: number): void => {
      const dtSec = Math.max(0, Math.min((nowMs - lastFrameMs) / 1000, 0.1));
      lastFrameMs = nowMs;

      timelinePlayer?.tick(dtSec);
      if (timelinePlayer?.isPlaying()) {
        playbackElapsedSec += dtSec;
        const shotSample = shotCamera?.sample(playbackElapsedSec) ?? null;
        if (shotSample) {
          cameraRig?.setGoalPose(shotSample.pose, shotSample.dampingRate);
        }
      }
      for (const [id, visual] of projectileVisuals.entries()) {
        if (!activeProjectileIds.has(id)) {
          visual.fadeTrail(dtSec);
        }
      }
      for (const handle of unitMeshes.values()) {
        handle.tick(dtSec);
      }
      if (unitLifeEffects) {
        for (const unitId of smokingUnitIds) {
          const handle = unitMeshes.get(unitId);
          if (handle?.group.visible) {
            unitLifeEffects.smokeTick(unitId, handle.group.position, dtSec);
          }
        }
      }
      chaffCloudOverlay?.tick(dtSec);
      shockwaveRings?.tick(dtSec);
      cameraShake.tick(dtSec);
      particlePool?.tick(dtSec, latestView?.wind);
      cameraRig?.tick(dtSec);
      windStreaks?.tick(dtSec);
      for (const wreck of wreckMeshes.values()) {
        wreck.tick(dtSec);
      }

      if (webglRenderer && scene && cameraRig) {
        protectOverlayColors();
        // The shake only rotates the camera for this draw; rig state and picking never see it.
        cameraShake.apply(cameraRig.camera);
        webglRenderer.render(scene, cameraRig.camera);
        cameraShake.restore(cameraRig.camera);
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
    mapPinOverlay?.drapeOnTerrain(liveTerrain);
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
    smokingUnitIds.clear();
    for (const unit of view.friendlyUnits) {
      seenIds.add(unit.id);
      if (isDamageSmoking(unit)) smokingUnitIds.add(unit.id);
      let handle = unitMeshes.get(unit.id);
      if (handle && handle.unitClass !== unit.unitClass) {
        scene.remove(handle.group);
        handle.dispose();
        unitMeshes.delete(unit.id);
        handle = undefined;
      }
      if (!handle) {
        handle = createUnitMesh(unit.id, unit.unitClass);
        handle.setTurretSlewSec(turretSlewSec());
        handle.setDishMotion(!clientSettings.reducedMotion);
        unitMeshes.set(unit.id, handle);
        scene.add(handle.group);
      }
      const isSelected = interactionState?.selectedUnitId === unit.id;
      const aim = isSelected ? interactionState.draftAim : null;
      handle.update(unit, aim, isSelected, liveTerrain ?? view.terrain);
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

      const width = Math.max(1, container.clientWidth || window.innerWidth || 1280);
      const height = Math.max(1, container.clientHeight || window.innerHeight || 720);

      webglRenderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
      webglRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      webglRenderer.setSize(width, height, false);
      webglRenderer.toneMapping = LOOK_TONE_MAPPING;
      webglRenderer.toneMappingExposure = LOOK_TONE_MAPPING_EXPOSURE;
      webglRenderer.shadowMap.enabled = true;
      webglRenderer.shadowMap.type = THREE.PCFShadowMap;
      webglRenderer.domElement.style.width = '100%';
      webglRenderer.domElement.style.height = '100%';
      webglRenderer.domElement.style.display = 'block';
      container.appendChild(webglRenderer.domElement);

      // Lighting suited for flat-shaded tabletop diorama readability
      const hemiLight = new THREE.HemisphereLight();
      scene.add(hemiLight);

      const sunLight = new THREE.DirectionalLight();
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
      const rimLight = createRimLight(sunLight.position);
      scene.add(rimLight);
      // Colours, intensities and the sun direction come from the match's Lighting Mood (#86).
      moodLights = { hemi: hemiLight, sun: sunLight, rim: rimLight };
      activeMood = null;
      applyMoodForSeed(initialView.seed);

      terrainMesh = createTerrainMesh(initialView.terrain);
      scene.add(terrainMesh.group);

      deploymentZoneOverlay = createDeploymentZoneOverlay();
      scene.add(deploymentZoneOverlay.group);

      originZoneOverlay = createOriginZoneOverlay();
      scene.add(originZoneOverlay.group);

      impactContactOverlay = createImpactContactOverlay();
      scene.add(impactContactOverlay.group);

      chaffCloudOverlay = createChaffCloudOverlay();
      chaffCloudOverlay.setMotion(!clientSettings.reducedMotion);
      scene.add(chaffCloudOverlay.group);

      mapPinOverlay = createMapPinOverlay();
      scene.add(mapPinOverlay.group);

      shotCamera = createShotCameraController();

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
          isCinematicActive: () => shotCamera?.isActive() === true,
          onManualOverride: () => {
            shotCamera?.overrideToManual();
            timelinePlayer?.skipHold();
          },
        },
      );
      cameraRig.syncFromView(initialView);
      liveOriginZones = [...initialView.intel.originZones];
      terrainMesh.setDeploymentZone(initialView.intel.deploymentZone);
      terrainMesh.setOriginZones(initialView.intel.originZones);
      deploymentZoneOverlay.sync(initialView.intel.deploymentZone, initialView.terrain);
      originZoneOverlay.sync(
        initialView.intel.originZones,
        initialView.intel.impactContacts,
        initialView.terrain,
      );
      impactContactOverlay.sync(initialView.intel.impactContacts, initialView.terrain);

      chaffCloudOverlay.sync(
        initialView.chaffClouds,
        initialView.terrain,
        initialView.turnNumber,
        initialView.viewerSide,
      );

      projectileGroup = new THREE.Group();
      projectileGroup.name = 'active-projectiles-group';
      scene.add(projectileGroup);

      trajectoryOverlay = createTrajectoryOverlay();
      scene.add(trajectoryOverlay.group);

      scootOverlay = createScootOverlay();
      scene.add(scootOverlay.group);

      // Empty until the app hands over a post-match Reveal model (#79).
      revealOverlay = createRevealOverlay();
      scene.add(revealOverlay.group);

      windStreaks = createWindStreaks();
      windStreaks.updateWind(initialView.wind);
      scene.add(windStreaks.group);

      shockwaveRings = createShockwaveRings();
      scene.add(shockwaveRings.group);

      // Sized so a full MLRS Salvo landing in one frame never recycles live particles (#78).
      particlePool = createParticlePool(IMPACT_PARTICLE_POOL_CAPACITY);
      scene.add(particlePool.object);
      if (cameraRig) {
        particlePool.setViewport(webglRenderer.domElement.height, cameraRig.camera.fov);
      }
      unitLifeEffects = createUnitLifeEffects(particlePool);
      unitLifeEffects.setQuality(clientSettings.effectsQuality);

      // Launch effects (#83) hear only the friendly `projectile_launched` cue, and can only
      // look up friendly Unit meshes, so a hidden enemy launch can never produce one (ADR-0001).
      launchEffects = createLaunchEffects({
        pool: particlePool,
        getUnit: (unitId) => unitMeshes.get(unitId),
        getQuality: () => clientSettings.effectsQuality,
      });

      cloneTerrainSnapshot(initialView.terrain);

      const syncProjectilesFrame = (frames: readonly ActiveProjectileFrame[]): void => {
        activeProjectileIds.clear();
        for (const frame of frames) {
          activeProjectileIds.add(frame.projectileId);
          let visual = projectileVisuals.get(frame.projectileId);
          if (!visual) {
            visual = createProjectileVisual(frame.ordnanceType);
            projectileVisuals.set(frame.projectileId, visual);
            projectileGroup?.add(visual.group);
            if (visual.trailObject) {
              projectileGroup?.add(visual.trailObject);
            }
          }
          visual.setVisible(true);
          visual.setPose(frame.position, frame.velocity);
        }
        for (const [id, visual] of projectileVisuals.entries()) {
          if (!activeProjectileIds.has(id)) {
            visual.setVisible(false);
          }
        }
      };

      timelinePlayer = createTimelinePlayer({
        onShellPose: () => {},
        onShellVisibility: () => {},
        onProjectilesFrame: syncProjectilesFrame,
        getCameraPosition: () => cameraRig?.camera.position ?? null,
        onApplyCraterPatch: (patch) => {
          terrainMesh?.applyCraterPatch(patch);
          applyPatchToLiveTerrain(patch);
        },
        onImpactEffect: (pos, ordnanceType) => {
          // Inputs are the impact position and ordnance type only, never hit/miss (ADR-0001).
          if (!isChaff(ordnanceType)) shockwaveRings?.trigger(pos, ordnanceType);
          if (particlePool) {
            emitImpactParticles(particlePool, pos, ordnanceType, clientSettings.effectsQuality);
          }
          if (cameraRig) {
            const cam = cameraRig.camera.position;
            cameraShake.addImpact(
              ordnanceType,
              Math.hypot(pos.x - cam.x, pos.y - cam.y, pos.z - cam.z),
            );
          }
        },
        onChaffCloudDeployed: (cloud) => {
          if (liveTerrain) chaffCloudOverlay?.addLive(cloud, liveTerrain);
        },
        onImpactContactPlotted: (intel) => {
          if (liveTerrain) {
            impactContactOverlay?.addLiveContact(intel, liveTerrain);
          }
        },
        onOriginZonePlotted: (intel, replacedId) => {
          liveOriginZones = [
            ...liveOriginZones.filter(
              (z) =>
                z.id !== intel.id &&
                z.id !== replacedId &&
                z.sourceUnitId !== intel.sourceUnitId,
            ),
            intel,
          ];
          terrainMesh?.setOriginZones(liveOriginZones);
          if (liveTerrain) {
            originZoneOverlay?.addLiveOriginZone(intel, replacedId, liveTerrain);
          }
        },
        onDeploymentZoneCleared: () => {
          terrainMesh?.setDeploymentZone(null);
          if (liveTerrain) {
            deploymentZoneOverlay?.sync(null, liveTerrain);
          }
        },
        onUnitDestroyed: (wreck, clearedIds, clearedOriginZoneId) => {
          upsertWreckMesh(wreck);
          if (liveTerrain && clearedIds.length > 0) {
            impactContactOverlay?.clearContactsByIds(clearedIds, liveTerrain);
          }
          if (clearedOriginZoneId !== null) {
            liveOriginZones = liveOriginZones.filter((z) => z.id !== clearedOriginZoneId);
            terrainMesh?.setOriginZones(liveOriginZones);
            if (liveTerrain) {
              originZoneOverlay?.clearOriginZoneById(clearedOriginZoneId, liveTerrain);
            }
          }
        },
        onUnitMovePose: (unitId, pos, headingRad) => {
          unitMeshes.get(unitId)?.setWorldPose(pos, liveTerrain, headingRad);
        },
        onFriendlyScootProgress: (unitId, _pos, headingRad) => {
          // Dust rises from where the mesh actually sits on the live (cratered) terrain.
          const handle = unitMeshes.get(unitId);
          if (handle?.group.visible) {
            unitLifeEffects?.scootProgress(unitId, handle.group.position, headingRad);
          }
        },
        onFriendlyDamage: (report) => {
          // Start smoking at the hit instead of waiting for the post-resolution view.
          const unit = latestView?.friendlyUnits.find((u) => u.id === report.unitId);
          if (unit && isDamageSmoking({ ...unit, hp: report.remainingHp })) {
            smokingUnitIds.add(unit.id);
          }
        },
      });

      latestView = initialView;
      syncUnitMeshes(initialView, null);
      syncWreckMeshes(initialView);
      scootOverlay.sync(initialView, null);

      // Unified 3D pointer picking: unit hull click selects Unit, LMB drag aims on terrain, Shift+LMB bends elevation
      const domEl = webglRenderer.domElement;
      let isTerrainDragging = false;
      let isShiftBending = false;
      let dragAnchor: Vec3 | null = null;
      let shiftStartY = 0;
      let shiftStartElDeg = 45;

      const toModifiers = (event: PointerEvent): PointerModifiers => ({
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
      });

      const setRayFromEvent = (event: PointerEvent): boolean => {
        if (!cameraRig) return false;
        const rect = domEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointerNdc, cameraRig.camera);
        return true;
      };

      const pickTerrain = (event: PointerEvent): Vec3 | null => {
        if (!terrainMesh || !setRayFromEvent(event)) return null;
        const hits = raycaster.intersectObject(terrainMesh.mesh, false);
        const first = hits[0];
        if (!first) return null;
        return { x: first.point.x, y: first.point.y, z: first.point.z };
      };

      const pickUnitId = (event: PointerEvent): string | null => {
        if (!setRayFromEvent(event) || unitMeshes.size === 0) return null;
        const groups: THREE.Object3D[] = [];
        for (const handle of unitMeshes.values()) {
          if (handle.group.visible) groups.push(handle.group);
        }
        const hits = raycaster.intersectObjects(groups, true);
        if (hits.length === 0) return null;
        let obj: THREE.Object3D | null = hits[0]!.object;
        while (obj) {
          if (typeof obj.userData?.unitId === 'string') {
            return obj.userData.unitId;
          }
          obj = obj.parent;
        }
        return null;
      };

      const emitShiftBend = (event: PointerEvent): void => {
        if (!dragAnchor || !latestView) return;
        const selectedId = latestInteraction?.selectedUnitId ?? latestView.friendlyUnits[0]?.id ?? null;
        const unit = latestView.friendlyUnits.find((u) => u.id === selectedId) ?? null;
        if (!unit) return;
        const dyPx = shiftStartY - event.clientY;
        const nextElDeg = Math.max(
          BALLISTICS_CONFIG.minElevationDeg,
          Math.min(BALLISTICS_CONFIG.maxElevationDeg, shiftStartElDeg + dyPx * 0.25),
        );
        const horizDist = Math.max(
          10,
          Math.hypot(dragAnchor.x - unit.position.x, dragAnchor.z - unit.position.z),
        );
        const deltaY = dragAnchor.y - unit.position.y;
        const virtualY =
          unit.position.y +
          0.25 * deltaY +
          0.25 * horizDist * Math.tan((nextElDeg * Math.PI) / 180);
        callbacks.onTerrainClick(
          { x: dragAnchor.x, y: virtualY, z: dragAnchor.z },
          { ...toModifiers(event), shiftKey: true },
        );
      };

      let playbackTapStart: { x: number; y: number } | null = null;

      // Touch: a finger commits nothing on contact, so that a second finger can still turn the
      // gesture into a camera pinch. A tap acts on release (select, aim, Scoot, pin); a drag aims
      // in Aim mode and only previews the path in Scoot mode, so a Scoot is never spent by a swipe.
      const TOUCH_TAP_SLOP_PX = 10;
      const activeTouchIds = new Set<number>();
      let pendingTouch: { id: number; x: number; y: number; moved: boolean } | null = null;

      const cancelTouchGesture = (): void => {
        pendingTouch = null;
        playbackTapStart = null;
        isTerrainDragging = false;
        isShiftBending = false;
      };

      const onPointerDown = (event: PointerEvent): void => {
        if (event.button !== 0 || event.altKey) return;
        if (event.pointerType === 'touch') {
          activeTouchIds.add(event.pointerId);
          if (activeTouchIds.size > 1) {
            cancelTouchGesture();
            return;
          }
          if (timelinePlayer?.isPlaying()) {
            playbackTapStart = { x: event.clientX, y: event.clientY };
            return;
          }
          pendingTouch = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
          if (latestInteraction?.mode === 'scoot') {
            callbacks.onTerrainHover(pickTerrain(event));
          }
          return;
        }
        handlePrimaryPress(event);
      };

      const handlePrimaryPress = (event: PointerEvent): void => {
        if (timelinePlayer?.isPlaying()) {
          playbackTapStart = { x: event.clientX, y: event.clientY };
          return;
        }
        if (latestInteraction?.mode === 'pin') {
          const terrainHit = pickTerrain(event);
          if (!terrainHit) return;
          callbacks.onTerrainClick(terrainHit, toModifiers(event));
          return;
        }
        if (!event.shiftKey) {
          const hitUnitId = pickUnitId(event);
          if (hitUnitId) {
            callbacks.onUnitClick(hitUnitId);
            return;
          }
        }
        if (event.shiftKey) {
          const fallbackAnchor =
            dragAnchor ?? latestInteraction?.aimPreview?.landingPoint ?? pickTerrain(event);
          if (!fallbackAnchor) return;
          dragAnchor = fallbackAnchor;
          isShiftBending = true;
          shiftStartY = event.clientY;
          shiftStartElDeg = latestInteraction?.draftAim.elevationDeg ?? 45;
          return;
        }
        const terrainHit = pickTerrain(event);
        if (!terrainHit) return;
        if (latestInteraction?.mode === 'aim') {
          isTerrainDragging = true;
          dragAnchor = terrainHit;
        }
        callbacks.onTerrainClick(terrainHit, toModifiers(event));
      };

      const onPointerMove = (event: PointerEvent): void => {
        if (latestInteraction?.mode !== 'aim') {
          isTerrainDragging = false;
          isShiftBending = false;
        }
        if (event.pointerType === 'touch') {
          if (!pendingTouch || pendingTouch.id !== event.pointerId) return;
          if (
            !pendingTouch.moved &&
            Math.hypot(event.clientX - pendingTouch.x, event.clientY - pendingTouch.y) <
              TOUCH_TAP_SLOP_PX
          ) {
            return;
          }
          pendingTouch.moved = true;
          const mode = latestInteraction?.mode;
          if (mode === 'aim') {
            isTerrainDragging = true;
          } else {
            if (mode === 'scoot') callbacks.onTerrainHover(pickTerrain(event));
            return;
          }
        }
        if (isShiftBending) {
          if (!event.shiftKey && isTerrainDragging) {
            isShiftBending = false;
          } else {
            emitShiftBend(event);
            return;
          }
        }
        if (isTerrainDragging) {
          if (event.shiftKey) {
            isShiftBending = true;
            shiftStartY = event.clientY;
            shiftStartElDeg = latestInteraction?.draftAim.elevationDeg ?? 45;
            emitShiftBend(event);
            return;
          }
          const terrainHit = pickTerrain(event);
          if (terrainHit) {
            dragAnchor = terrainHit;
            callbacks.onTerrainClick(terrainHit, toModifiers(event));
          }
          return;
        }
        if (event.target === domEl) {
          callbacks.onTerrainHover(pickTerrain(event));
        }
      };

      const onPointerUp = (event: PointerEvent): void => {
        if (event.pointerType === 'touch') {
          activeTouchIds.delete(event.pointerId);
          const touch = pendingTouch;
          if (touch && touch.id === event.pointerId) {
            pendingTouch = null;
            if (event.type === 'pointerup' && !touch.moved) {
              handlePrimaryPress(event);
            }
          }
          if (event.type !== 'pointerup') playbackTapStart = null;
        }
        if (playbackTapStart !== null) {
          const dist = Math.hypot(event.clientX - playbackTapStart.x, event.clientY - playbackTapStart.y);
          playbackTapStart = null;
          if (dist < 6 && timelinePlayer?.isPlaying()) {
            if (timelinePlayer.isInPostHold()) {
              timelinePlayer.skipHold();
            } else {
              timelinePlayer.fastForward();
            }
          }
        }
        isTerrainDragging = false;
        isShiftBending = false;
      };

      domEl.addEventListener('pointerdown', onPointerDown);
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
      disposePointerAim = () => {
        domEl.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
      };

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(handleResize);
        resizeObserver.observe(container);
      }
      window.addEventListener('resize', handleResize);

      startLoop();
    },

    syncView(view: FactionView, interactionState: InteractionState): void {
      // Cheap path: the app re-syncs with the *same* FactionView object for pure
      // interaction changes (Scoot hover, aim nudges, mode toggles). Only a new view,
      // or live playback mutations since the last sync, warrant the full view resync.
      const viewChanged = view !== latestView || liveStateDirty;
      latestView = view;
      latestInteraction = interactionState;
      if (viewChanged) {
        liveStateDirty = false;
        applyMoodForSeed(view.seed);
        cloneTerrainSnapshot(view.terrain);
        // Re-uploads the terrain grid only if its heights actually differ (crater, new match).
        terrainMesh?.syncFromTerrainView(view.terrain);
        liveOriginZones = [...view.intel.originZones];
        terrainMesh?.setDeploymentZone(view.intel.deploymentZone);
        terrainMesh?.setOriginZones(view.intel.originZones);
        deploymentZoneOverlay?.sync(view.intel.deploymentZone, view.terrain);
        originZoneOverlay?.sync(
          view.intel.originZones,
          view.intel.impactContacts,
          view.terrain,
        );
        impactContactOverlay?.sync(view.intel.impactContacts, view.terrain);
        chaffCloudOverlay?.sync(
          view.chaffClouds,
          view.terrain,
          view.turnNumber,
          view.viewerSide,
        );
        cameraRig?.syncFromView(view);
        syncWreckMeshes(view);
        windStreaks?.updateWind(view.wind);
      }
      syncUnitMeshes(view, interactionState);
      const showPreview =
        interactionState.playbackPhase === 'idle' &&
        interactionState.mode === 'aim' &&
        view.matchOutcome === null;
      trajectoryOverlay?.update({
        preview: interactionState.aimPreview,
        showPreview,
        showGhostArc: interactionState.showGhostArc,
        ghostArcPoints: interactionState.ghostArcPoints,
        terrain: liveTerrain ?? view.terrain,
        ordnance: interactionState.ordnance ?? 'he',
      });
      scootOverlay?.sync(view, interactionState);
      // Frees every Reveal buffer as soon as the model goes away (Reveal off, New Match).
      revealOverlay?.sync(interactionState.reveal ?? null, liveTerrain ?? view.terrain);
      if (webglRenderer) {
        webglRenderer.domElement.style.cursor = interactionState.mode === 'pin' ? 'crosshair' : '';
      }
      if (viewChanged || interactionState.mapPins !== lastSyncedMapPins) {
        lastSyncedMapPins = interactionState.mapPins;
        mapPinOverlay?.sync(interactionState.mapPins ?? [], liveTerrain ?? view.terrain);
      }
    },

    playTimeline(timeline: ResolutionTimeline, onCue: (cue: PlaybackCue) => void): Promise<void> {
      if (!timelinePlayer) {
        return Promise.resolve();
      }
      liveStateDirty = true;
      for (const visual of projectileVisuals.values()) {
        projectileGroup?.remove(visual.group);
        if (visual.trailObject) {
          projectileGroup?.remove(visual.trailObject);
        }
        visual.dispose();
      }
      projectileVisuals.clear();
      activeProjectileIds.clear();
      unitLifeEffects?.reset();

      trajectoryOverlay?.update({
        preview: null,
        showPreview: false,
        showGhostArc: false,
        ghostArcPoints: null,
      });
      scootOverlay?.setActiveScootVisible(false);

      playbackElapsedSec = 0;
      let extraHoldSec = 0;
      // Reduced motion: keep the player's own camera instead of flying the cinematic shot camera.
      if (shotCamera && cameraRig && !clientSettings.reducedMotion) {
        const started =
          shotCamera.startPlayerShot(
            timeline,
            cameraRig.getPose(),
            cameraRig.camera.fov,
            cameraRig.camera.aspect,
          ) || shotCamera.startIncomingFire(timeline, cameraRig.getPose());
        if (started) {
          extraHoldSec = shotCamera.getImpactHoldSec();
          const initialSample = shotCamera.sample(0);
          if (initialSample) {
            cameraRig.setGoalPose(initialSample.pose, initialSample.dampingRate);
          }
        }
      }

      const onCueWithEffects = (cue: PlaybackCue): void => {
        launchEffects?.handleCue(cue);
        onCue(cue);
      };

      return timelinePlayer.play(timeline, onCueWithEffects, { extraHoldSec }).then(() => {
        const returnPose = shotCamera?.finishAndGetReturnPose() ?? null;
        if (returnPose) {
          cameraRig?.setGoalPose(returnPose);
        }
      });
    },

    applySettings(settings: ClientSettings): void {
      clientSettings = settings;
      unitLifeEffects?.setQuality(settings.effectsQuality);
      for (const handle of unitMeshes.values()) {
        handle.setTurretSlewSec(turretSlewSec());
        handle.setDishMotion(!clientSettings.reducedMotion);
      }
      chaffCloudOverlay?.setMotion(!settings.reducedMotion);
      cameraShake.setEnabled(!settings.reducedMotion);
      if (settings.reducedMotion && shotCamera?.isActive()) {
        shotCamera.overrideToManual();
      }
    },

    focusCamera(target: CameraFocusTarget): void {
      shotCamera?.overrideToManual();
      cameraRig?.focus(target);
    },

    cancelCinematic(): void {
      const wasActive = shotCamera?.isActive() === true;
      shotCamera?.overrideToManual();
      cameraRig?.cancelTransition();
      if (timelinePlayer?.isPlaying()) {
        if (wasActive && !timelinePlayer.isInPostHold()) {
          timelinePlayer.skipHold();
        } else {
          timelinePlayer.fastForward();
        }
      }
    },

    dispose(): void {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      window.removeEventListener('resize', handleResize);
      resizeObserver?.disconnect();
      resizeObserver = null;
      disposePointerAim?.();
      disposePointerAim = null;

      timelinePlayer?.cancel();
      timelinePlayer = null;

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
      originZoneOverlay?.dispose();
      originZoneOverlay = null;
      liveOriginZones = [];
      impactContactOverlay?.dispose();
      impactContactOverlay = null;
      chaffCloudOverlay?.dispose();
      chaffCloudOverlay = null;
      mapPinOverlay?.dispose();
      mapPinOverlay = null;
      lastSyncedMapPins = undefined;
      for (const visual of projectileVisuals.values()) {
        visual.dispose();
      }
      projectileVisuals.clear();
      activeProjectileIds.clear();
      projectileGroup = null;
      shotCamera?.reset();
      shotCamera = null;
      trajectoryOverlay?.dispose();
      trajectoryOverlay = null;
      scootOverlay?.dispose();
      scootOverlay = null;
      revealOverlay?.dispose();
      revealOverlay = null;
      windStreaks?.dispose();
      windStreaks = null;
      shockwaveRings?.dispose();
      shockwaveRings = null;
      cameraShake.cancel();
      launchEffects = null;
      particlePool?.dispose();
      particlePool = null;
      unitLifeEffects = null;
      smokingUnitIds.clear();
      backdropTexture?.dispose();
      backdropTexture = null;
      moodLights = null;
      activeMood = null;
      hostContainer?.removeAttribute('data-lighting-mood');
      latestView = null;
      latestInteraction = null;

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
