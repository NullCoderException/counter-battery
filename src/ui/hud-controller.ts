import type { HudController, HudHandlers, HudState, HudToast } from '../contracts/client';
import { createBatteryCards } from './battery-cards';
import { createBookmarkStrip } from './bookmark-strip';
import { createFireControlDock } from './fire-control-dock';
import { createMatchEndModal } from './match-end-modal';
import { createStatusBanner } from './status-banner';
import { createWindCompass } from './wind-compass';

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
  const topCenter = document.createElement('div');
  topCenter.className = 'cb-hud-top-center';
  const bookmarkStrip = createBookmarkStrip(handlers);
  const windCompass = createWindCompass();
  topCenter.append(bookmarkStrip.element, windCompass.element);
  const topRightSpacer = document.createElement('div');
  topRightSpacer.className = 'cb-hud-top-right';
  topRow.append(statusBanner.bannerEl, topCenter, topRightSpacer);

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
      windCompass.update(hudState);
      batteryCards.update(hudState);
      fireDock.update(hudState);
      matchEndModal.update(hudState);
    },

    pushToast(toast: HudToast): void {
      statusBanner.pushToast(toast);
    },

    dispose(): void {
      statusBanner.dispose();
      windCompass.dispose();
      batteryCards.dispose();
      bookmarkStrip.dispose();
      fireDock.dispose();
      matchEndModal.dispose();
      root.remove();
    },
  };
}
