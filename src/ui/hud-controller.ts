import type { HudController, HudHandlers, HudState, HudToast } from '../contracts/client';
import { createBatteryCards } from './battery-cards';
import { createBookmarkStrip } from './bookmark-strip';
import { createFireControlDock } from './fire-control-dock';
import { createHotkeyOverlay } from './hotkey-overlay';
import { createIntelFeed } from './intel-feed';
import { createMatchEndModal } from './match-end-modal';
import { createMatchStartModal } from './match-start-modal';
import { createRevealPanel } from './reveal-panel';
import { createSettingsControl } from './settings-control';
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
  topRow.dataset.hudTop = 'true';

  const statusBanner = createStatusBanner();
  const matchStartModal = createMatchStartModal(handlers);
  const topLeft = document.createElement('div');
  topLeft.className = 'cb-hud-top-left';
  topLeft.append(statusBanner.bannerEl, matchStartModal.difficultyPillEl);

  const topCenter = document.createElement('div');
  topCenter.className = 'cb-hud-top-center';
  const bookmarkStrip = createBookmarkStrip(handlers);
  const windCompass = createWindCompass();
  topCenter.append(bookmarkStrip.element, windCompass.element);
  const topRight = document.createElement('div');
  topRight.className = 'cb-hud-top-right';
  const intelFeed = createIntelFeed(handlers);
  const hotkeyOverlay = createHotkeyOverlay(handlers);
  const settingsControl = createSettingsControl(handlers);
  topRight.append(intelFeed.element, settingsControl.element, hotkeyOverlay.triggerBtnEl);
  topRow.append(topLeft, topCenter, topRight);

  const bottomRow = document.createElement('div');
  bottomRow.className = 'cb-hud-bottom';
  bottomRow.dataset.hudBottom = 'true';
  bottomRow.dataset.playbackActive = 'false';

  // Compact ADR-0001-safe status pill left behind when the bottom docks collapse during playback.
  const playbackPill = document.createElement('div');
  playbackPill.className = 'cb-hud-playback-pill';
  playbackPill.dataset.hudPlaybackPill = 'true';
  playbackPill.setAttribute('role', 'status');
  playbackPill.hidden = true;

  const batteryCards = createBatteryCards(handlers);
  const fireDock = createFireControlDock(handlers);
  bottomRow.append(batteryCards.element, fireDock.element);

  const matchEndModal = createMatchEndModal(handlers);
  const revealPanel = createRevealPanel(handlers);

  root.append(
    topRow,
    statusBanner.toastRegionEl,
    matchEndModal.showSummaryPillEl,
    revealPanel.element,
    playbackPill,
    bottomRow,
    hotkeyOverlay.overlayEl,
    matchStartModal.modalEl,
    matchEndModal.modalEl,
  );
  container.appendChild(root);

  return {
    update(hudState: HudState): void {
      statusBanner.update(hudState);
      windCompass.update(hudState);
      bookmarkStrip.update(hudState);
      intelFeed.update(hudState);
      batteryCards.update(hudState);
      fireDock.update(hudState);
      hotkeyOverlay.update(hudState);
      settingsControl.update(hudState);
      matchStartModal.update(hudState);
      matchEndModal.update(hudState);
      revealPanel.update(hudState);

      // Lets the phone layout drop the spent Fire Control dock once the match is over.
      root.dataset.matchOver = hudState.matchOutcome !== null ? 'true' : 'false';

      const isPlayback = hudState.playbackPhase !== 'idle';
      bottomRow.dataset.playbackActive = isPlayback ? 'true' : 'false';
      const pillText = isPlayback ? hudState.statusPillText : null;
      playbackPill.hidden = pillText === null;
      playbackPill.dataset.playbackPhase = hudState.playbackPhase;
      playbackPill.textContent = pillText ?? '';
    },

    pushToast(toast: HudToast): void {
      statusBanner.pushToast(toast);
    },

    dispose(): void {
      statusBanner.dispose();
      windCompass.dispose();
      intelFeed.dispose();
      batteryCards.dispose();
      bookmarkStrip.dispose();
      fireDock.dispose();
      hotkeyOverlay.dispose();
      settingsControl.dispose();
      matchStartModal.dispose();
      matchEndModal.dispose();
      revealPanel.dispose();
      root.remove();
    },
  };
}
