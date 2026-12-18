import type { HudHandlers, HudState, SectorBookmark } from '../contracts/client';

export interface BookmarkStripHandle {
  readonly element: HTMLElement;
  setActive(bookmark: SectorBookmark | null): void;
  /** Highlight follows `hudState.activeBookmark`, so keyboard `1`/`2`/`3` and clicks agree. */
  update(hudState: HudState): void;
  dispose(): void;
}

const BOOKMARK_ITEMS: readonly {
  readonly bookmark: SectorBookmark;
  readonly keyHint: string;
  readonly label: string;
}[] = [
  { bookmark: 'friendly', keyHint: '1', label: 'Friendly' },
  { bookmark: 'valley', keyHint: '2', label: 'Valley' },
  { bookmark: 'target', keyHint: '3', label: 'Target' },
] as const;

export function createBookmarkStrip(handlers: HudHandlers): BookmarkStripHandle {
  const nav = document.createElement('nav');
  nav.className = 'cb-bookmark-strip';
  nav.setAttribute('aria-label', 'Sector Bookmarks');
  nav.dataset.hudBookmarks = 'true';

  const buttons = new Map<SectorBookmark, HTMLButtonElement>();
  const cleanups: Array<() => void> = [];

  const setActive = (active: SectorBookmark | null): void => {
    for (const [bookmark, btn] of buttons.entries()) {
      const isActive = bookmark === active;
      btn.dataset.active = isActive ? 'true' : 'false';
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }
  };

  for (const item of BOOKMARK_ITEMS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cb-bookmark-btn';
    btn.dataset.hudBookmark = item.bookmark;
    btn.title = `Focus ${item.label} sector [${item.keyHint}]`;

    const keyEl = document.createElement('span');
    keyEl.className = 'cb-bookmark-btn__key';
    keyEl.textContent = item.keyHint;

    const labelEl = document.createElement('span');
    labelEl.className = 'cb-bookmark-btn__label';
    labelEl.textContent = item.label;

    btn.append(keyEl, labelEl);

    const onClick = (): void => {
      // Optimistic highlight; the next HUD update (from app session state) is authoritative.
      setActive(item.bookmark);
      handlers.onFocusBookmark(item.bookmark);
    };
    btn.addEventListener('click', onClick);
    cleanups.push(() => btn.removeEventListener('click', onClick));

    buttons.set(item.bookmark, btn);
    nav.appendChild(btn);
  }

  setActive('valley');

  return {
    element: nav,
    setActive,
    update(hudState: HudState): void {
      setActive(hudState.activeBookmark);
    },
    dispose(): void {
      for (const cleanup of cleanups) {
        cleanup();
      }
      buttons.clear();
    },
  };
}
