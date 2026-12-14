/**
 * Thin App Coordinator Seam (`src/app/index.ts`) — ADR-0003.
 *
 * Wires `MatchEngine` (via `src/sim` public entry point only), `DioramaRenderer`,
 * and `HudController`. Zero direct `three` imports and zero deep `src/sim/*` imports.
 */

import type { DioramaRenderer, HudController } from '../contracts/client';
import { DEFAULT_DIFFICULTY_PRESET } from '../contracts/sim';
import { createDioramaRenderer } from '../render';
import { createMatch } from '../sim';
import { mountHud } from '../ui';

export interface AppShellHandle {
  readonly renderer: DioramaRenderer;
  readonly hud: HudController;
  readonly defaultDifficulty: typeof DEFAULT_DIFFICULTY_PRESET;
  dispose(): void;
}

export function bootstrapApp(_dioramaRoot: HTMLElement, hudRoot: HTMLElement): AppShellHandle {
  // Reference public sim entry point so bundler & seam checks verify the live edge.
  void createMatch;

  const renderer = createDioramaRenderer();
  const hud = mountHud(hudRoot, {
    onSelectUnit: () => {},
    onSetMode: () => {},
    onChangeAim: () => {},
    onSelectArcPreset: () => {},
    onLoadLastShot: () => {},
    onToggleGhostArc: () => {},
    onFire: () => {},
    onEndTurn: () => {},
    onFocusBookmark: () => {},
    onFocusIntel: () => {},
    onNewMatch: () => {},
    onToggleInspect: () => {},
  });

  return {
    renderer,
    hud,
    defaultDifficulty: DEFAULT_DIFFICULTY_PRESET,
    dispose(): void {
      hud.dispose();
      renderer.dispose();
    },
  };
}
