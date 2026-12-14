/**
 * Public HUD Seam (`src/ui/index.ts`) — ADR-0003.
 *
 * Pure DOM/CSS adapter consuming serializable `HudState` snapshots and emitting
 * semantic `HudHandlers` callbacks. Zero `three`, `src/render/`, or `src/sim/` imports.
 */

import './hud.css';
import type { MountHudFn } from '../contracts/client';
import { createHudController } from './hud-controller';

export const mountHud: MountHudFn = (container, handlers) =>
  createHudController(container, handlers);
