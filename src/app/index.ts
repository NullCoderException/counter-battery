/**
 * Thin App Coordinator Seam (`src/app/index.ts`) — ADR-0003.
 *
 * Wires `MatchEngine` (via `src/sim` public entry point only), `DioramaRenderer`,
 * and `HudController`. Zero direct `three` imports and zero deep `src/sim/*` imports.
 */

import {
  createAppCoordinator,
  type AppShellHandle,
  type BootstrapAppOptions,
} from './coordinator';

export type { AppShellHandle, BootstrapAppOptions };

export function bootstrapApp(
  dioramaRoot: HTMLElement,
  hudRoot: HTMLElement,
  options?: BootstrapAppOptions,
): AppShellHandle {
  return createAppCoordinator(dioramaRoot, hudRoot, options);
}

export {
  mountAudioSoundboard,
  type AudioSoundboardHandle,
  type AudioSoundboardOptions,
} from './audio-soundboard';
export { isAudioSoundboardRoute } from './fixture-harness';
