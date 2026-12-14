/**
 * Public HUD Seam (`src/ui/index.ts`) — ADR-0003.
 *
 * Pure DOM/CSS adapter consuming serializable `HudState` snapshots and emitting
 * semantic `HudHandlers` callbacks. Zero `three`, `src/render/`, or `src/sim/` imports.
 */

import type { HudController, HudHandlers, HudState, HudToast, MountHudFn } from '../contracts/client';

export const mountHud: MountHudFn = (
  container: HTMLElement,
  _handlers: HudHandlers,
): HudController => {
  const root = document.createElement('div');
  root.className = 'cb-hud-root';
  root.dataset.hudRoot = 'true';

  const statusBanner = document.createElement('div');
  statusBanner.className = 'cb-hud-status';
  statusBanner.dataset.hudStatus = 'true';
  root.appendChild(statusBanner);

  const toastRegion = document.createElement('div');
  toastRegion.className = 'cb-hud-toasts';
  toastRegion.dataset.hudToasts = 'true';
  root.appendChild(toastRegion);

  container.appendChild(root);

  return {
    update(hudState: HudState): void {
      statusBanner.textContent =
        hudState.statusPillText ?? `Turn ${hudState.turnNumber} · ${hudState.activeSide.toUpperCase()}`;
    },

    pushToast(toast: HudToast): void {
      const item = document.createElement('div');
      item.className = `cb-hud-toast cb-hud-toast--${toast.tone}`;
      item.dataset.toastTone = toast.tone;
      item.textContent = toast.message;
      toastRegion.appendChild(item);
    },

    dispose(): void {
      root.remove();
    },
  };
};
