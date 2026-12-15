import type { HudState, HudToast } from '../contracts/client';

export interface StatusBannerView {
  readonly bannerEl: HTMLElement;
  readonly toastRegionEl: HTMLElement;
  update(hudState: HudState): void;
  pushToast(toast: HudToast): void;
  dispose(): void;
}

export function createStatusBanner(): StatusBannerView {
  const bannerEl = document.createElement('div');
  bannerEl.className = 'cb-hud-status';
  bannerEl.dataset.hudStatus = 'true';

  const toastRegionEl = document.createElement('div');
  toastRegionEl.className = 'cb-hud-toasts';
  toastRegionEl.dataset.hudToasts = 'true';

  const timers = new Set<ReturnType<typeof setTimeout>>();

  return {
    bannerEl,
    toastRegionEl,

    update(hudState: HudState): void {
      // Playback status pills render in the collapsed bottom-dock pill (hud-controller).
      bannerEl.textContent = `Turn ${hudState.turnNumber} · ${hudState.activeSide.toUpperCase()}`;
    },

    pushToast(toast: HudToast): void {
      const item = document.createElement('div');
      item.className = `cb-hud-toast cb-hud-toast--${toast.tone}`;
      item.dataset.toastTone = toast.tone;
      item.textContent = toast.message;
      toastRegionEl.appendChild(item);

      const durationMs = toast.durationMs ?? 3000;
      if (durationMs > 0) {
        const timer = setTimeout(() => {
          timers.delete(timer);
          item.remove();
        }, durationMs);
        timers.add(timer);
      }
    },

    dispose(): void {
      for (const timer of timers) {
        clearTimeout(timer);
      }
      timers.clear();
    },
  };
}
