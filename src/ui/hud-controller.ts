import type { HudController, HudHandlers, HudState, HudToast } from '../contracts/client';
import { createFireControlDock } from './fire-control-dock';
import { createStatusBanner } from './status-banner';

export function createHudController(
  container: HTMLElement,
  handlers: HudHandlers,
): HudController {
  const root = document.createElement('div');
  root.className = 'cb-hud-root';
  root.dataset.hudRoot = 'true';

  const topRow = document.createElement('div');
  topRow.className = 'cb-hud-top';

  const statusBanner = createStatusBanner();
  topRow.appendChild(statusBanner.bannerEl);

  const bottomRow = document.createElement('div');
  bottomRow.className = 'cb-hud-bottom';

  const fireDock = createFireControlDock(handlers);
  bottomRow.appendChild(fireDock.element);

  root.append(topRow, statusBanner.toastRegionEl, bottomRow);
  container.appendChild(root);

  return {
    update(hudState: HudState): void {
      statusBanner.update(hudState);
      fireDock.update(hudState);
    },

    pushToast(toast: HudToast): void {
      statusBanner.pushToast(toast);
    },

    dispose(): void {
      statusBanner.dispose();
      fireDock.dispose();
      root.remove();
    },
  };
}
