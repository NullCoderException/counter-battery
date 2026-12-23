/**
 * Public HUD Seam (`src/ui/index.ts`) — ADR-0003.
 *
 * Pure DOM/CSS adapter consuming serializable `HudState` snapshots and emitting
 * semantic `HudHandlers` callbacks. Zero `three`, `src/render/`, or `src/sim/` imports.
 */

import './hud.css';
import './hud-mobile.css';
import type { MountHudFn } from '../contracts/client';
import { createHudController } from './hud-controller';

export { resolveSmartInteractionMode, type SmartModeTrigger } from './scoot-controls';

export const mountHud: MountHudFn = (container, handlers) =>
  createHudController(container, handlers);
