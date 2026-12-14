/**
 * Public Presentation Seam (`src/render/index.ts`) — ADR-0003.
 *
 * All Three.js objects live behind `DioramaRenderer`; zero `THREE.*` types
 * cross out of this module.
 */

import * as THREE from 'three';
import type {
  CameraFocusTarget,
  DioramaRenderer,
  InteractionState,
  PlaybackCue,
  RendererCallbacks,
} from '../contracts/client';
import type { FactionView, ResolutionTimeline } from '../contracts/sim';

export function createDioramaRenderer(): DioramaRenderer {
  let scene: THREE.Scene | null = null;
  let hostContainer: HTMLElement | null = null;

  return {
    mount(container: HTMLElement, _initialView: FactionView, _callbacks: RendererCallbacks): void {
      hostContainer = container;
      scene = new THREE.Scene();
      scene.name = 'counter-battery-diorama';
    },

    syncView(_view: FactionView, _interactionState: InteractionState): void {
      // Implemented in Phase 0.5 walking skeleton (issue #32).
    },

    async playTimeline(
      _timeline: ResolutionTimeline,
      _onCue: (cue: PlaybackCue) => void,
    ): Promise<void> {
      // Implemented in Phase 0.5 walking skeleton (issue #32).
    },

    focusCamera(_target: CameraFocusTarget): void {
      // Implemented in Phase 1 camera rig.
    },

    cancelCinematic(): void {
      // Implemented in Phase 1 camera rig.
    },

    dispose(): void {
      scene?.clear();
      scene = null;
      hostContainer = null;
      void hostContainer;
    },
  };
}
