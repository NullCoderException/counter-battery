import type { HudController, HudHandlers, HudState, HudToast } from '../contracts/client';
import { createBatteryCards } from './battery-cards';
import { createBookmarkStrip } from './bookmark-strip';
import { createFireControlDock } from './fire-control-dock';
import { createMatchEndModal } from './match-end-modal';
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
  const bookmarkStrip = createBookmarkStrip(handlers);
  topRow.append(statusBanner.bannerEl, bookmarkStrip.element);

  const bottomRow = document.createElement('div');
  bottomRow.className = 'cb-hud-bottom';

  const batteryCards = createBatteryCards(handlers);
  const fireDock = createFireControlDock(handlers);
  bottomRow.append(batteryCards.element, fireDock.element);

  const matchEndModal = createMatchEndModal(handlers);

  root.append(
    topRow,
    statusBanner.toastRegionEl,
    matchEndModal.showSummaryPillEl,
    bottomRow,
    matchEndModal.modalEl,
  );
  container.appendChild(root);

  return {
    update(hudState: HudState): void {
      statusBanner.update(hudState);
      batteryCards.update(hudState);
      fireDock.update(hudState);
      matchEndModal.update(hudState);
    },

    pushToast(toast: HudToast): void {
      statusBanner.pushToast(toast);
    },

    dispose(): void {
      statusBanner.dispose();
      batteryCards.dispose();
      bookmarkStrip.dispose();
      fireDock.dispose();
      matchEndModal.dispose();
      root.remove();
    },
  };
}
