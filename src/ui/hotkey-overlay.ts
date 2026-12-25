import type { HudHandlers, HudState } from '../contracts/client';
import { UNIT_PROFILES } from '../contracts/sim';

export interface HotkeyOverlayView {
  readonly triggerBtnEl: HTMLButtonElement;
  readonly overlayEl: HTMLDivElement;
  update(hudState: HudState): void;
  dispose(): void;
}

interface HotkeyGroup {
  readonly title: string;
  /** Shown only where a touch screen is present (hidden by `hud-mobile.css` elsewhere). */
  readonly touchOnly?: boolean;
  readonly items: ReadonlyArray<{ readonly keys: string; readonly description: string }>;
}

const CLASS_PROFILES = Object.values(UNIT_PROFILES);

const HOTKEY_GROUPS: readonly HotkeyGroup[] = [
  {
    title: 'Touch Screen',
    touchOnly: true,
    items: [
      { keys: 'Tap / Drag on Terrain', description: 'Aim the selected Unit at the ground point' },
      { keys: 'Tap in Scoot Mode', description: 'Scoot there (drag first to preview the path)' },
      { keys: 'Tap Card or Hull', description: 'Select a friendly Unit' },
      { keys: 'Pinch', description: 'Zoom in / out' },
      { keys: 'Two-Finger Drag / Twist', description: 'Slide the view over the Battlefield / turn it' },
      { keys: 'Tap during Playback', description: 'Fast-forward the shot' },
    ],
  },
  {
    title: 'Camera & Navigation',
    items: [
      { keys: 'RMB Drag / Opt+LMB / Off-Map Drag', description: 'Free 3D camera orbit' },
      { keys: 'Scroll Wheel', description: 'Zoom in / out' },
      { keys: '1 / 2 / 3', description: 'Sector Bookmarks (Friendly / Valley / Target)' },
      { keys: 'Click Enemy Intel Strip', description: 'Focus camera on Origin Zone, Contact, or Wreck' },
      { keys: 'Esc / Drag', description: 'Override cinematic shot camera immediately' },
    ],
  },
  {
    title: 'Battery & Shoot-and-Scoot',
    items: [
      { keys: 'Tab / Click Card or Hull', description: `Select friendly ${CLASS_PROFILES.map((p) => p.displayName).join(' / ')}` },
      { keys: 'M', description: 'Toggle Aim / Scoot mode' },
      { keys: 'P', description: 'Toggle Pin mode (place or remove chalk map pins)' },
      { keys: 'LMB inside Cyan Footprint', description: 'Scoot the selected Unit: 1 ◆ buys a Movement Budget, the rest of it is free' },
      { keys: 'R', description: 'Reload an empty MLRS rack (1 ◆), with a free Scoot if it has not fired this turn' },
      { keys: 'C', description: 'Howitzer: switch between HE and Chaff. A Chaff Cloud over your guns widens the Origin Zones of shots fired inside it. Chaff costs 1 ◆ and leaves the Howitzer its shot' },
      { keys: 'O', description: 'Overclock the Radar Truck (1 ◆): tighter Origin Zones from the enemy’s next shots, but it reveals the truck’s area' },
      { keys: '◆ ◆ ◆', description: 'Command Pips per turn: an MLRS Salvo costs 2, Howitzer fire, Chaff, Scoot, Reload and Overclock 1 each. One Fire Action per Unit, Chaff not counted' },
    ],
  },
  {
    title: 'Hybrid Aiming & Fire Control',
    items: [
      { keys: 'LMB Click / Drag on Terrain', description: 'Rough-in Azimuth & Power to ground point' },
      { keys: 'Shift + LMB Drag', description: 'Bend trajectory Elevation vertically' },
      { keys: 'A / D · W / S · Q / E', description: 'Nudge Azimuth / Elevation / Power (hold Shift for fine 0.2 steps)' },
      { keys: 'L / G', description: 'Load previous firing solution / Toggle Ghost Arc' },
      { keys: 'Space / Fire', description: 'Fire two Howitzer shells (1 ◆) or a 6-rocket MLRS Salvo (2 ◆)' },
      { keys: 'End Turn', description: 'End the turn (asks first while a Command Pip is unspent)' },
    ],
  },
  {
    title: 'Interface',
    items: [
      { keys: '? / H', description: 'Toggle this Hotkey Cheat-Sheet' },
      { keys: 'Esc', description: 'Close overlay or release cinematic camera' },
    ],
  },
];

/**
 * On-demand `?` / `H` Hotkey Cheat-Sheet and top-right `?` trigger button (#39 AC5).
 * Lists all mouse/keyboard controls and explicitly clarifies the meaning of the
 * friendly Cyan scoot-clearance ring vs. the opponent's hidden offset Origin Zone (ADR-0002).
 */
export function createHotkeyOverlay(handlers: HudHandlers): HotkeyOverlayView {
  let localFallbackOpen = false;

  const triggerToggle = (): void => {
    if (handlers.onToggleHotkeyOverlay) {
      handlers.onToggleHotkeyOverlay();
    } else {
      localFallbackOpen = !localFallbackOpen;
      overlayEl.hidden = !localFallbackOpen;
      triggerBtnEl.setAttribute('aria-expanded', localFallbackOpen ? 'true' : 'false');
    }
  };

  const triggerBtnEl = document.createElement('button');
  triggerBtnEl.type = 'button';
  triggerBtnEl.className = 'cb-hotkey-btn';
  triggerBtnEl.dataset.hudAction = 'toggle-hotkeys';
  triggerBtnEl.textContent = '?';
  triggerBtnEl.title = 'Controls & Counter-Battery Help (? / H)';
  triggerBtnEl.setAttribute('aria-label', 'Toggle Hotkey Cheat-Sheet (? or H)');
  triggerBtnEl.setAttribute('aria-expanded', 'false');
  triggerBtnEl.addEventListener('click', triggerToggle);

  const overlayEl = document.createElement('div');
  overlayEl.className = 'cb-hotkey-overlay';
  overlayEl.dataset.hotkeyOverlay = 'true';
  overlayEl.setAttribute('role', 'dialog');
  overlayEl.setAttribute('aria-modal', 'true');
  overlayEl.setAttribute('aria-label', 'Controls and Hotkey Cheat-Sheet');
  overlayEl.hidden = true;

  overlayEl.addEventListener('click', (event) => {
    if (event.target === overlayEl) {
      triggerToggle();
    }
  });

  const panel = document.createElement('div');
  panel.className = 'cb-hotkey-panel';

  const header = document.createElement('div');
  header.className = 'cb-hotkey-panel__header';

  const title = document.createElement('h2');
  title.className = 'cb-hotkey-panel__title';
  title.textContent = 'Tactical Controls & Hotkeys';

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'cb-hotkey-panel__close';
  closeBtn.dataset.hudAction = 'close-hotkeys';
  closeBtn.textContent = 'Close [Esc]';
  closeBtn.addEventListener('click', triggerToggle);

  header.append(title, closeBtn);

  const grid = document.createElement('div');
  grid.className = 'cb-hotkey-grid';

  for (const group of HOTKEY_GROUPS) {
    const section = document.createElement('section');
    section.className = 'cb-hotkey-group';
    if (group.touchOnly) section.dataset.touchOnly = 'true';

    const heading = document.createElement('h3');
    heading.className = 'cb-hotkey-group__title';
    heading.textContent = group.title;
    section.appendChild(heading);

    const list = document.createElement('dl');
    list.className = 'cb-hotkey-list';
    for (const item of group.items) {
      const row = document.createElement('div');
      row.className = 'cb-hotkey-row';

      const dt = document.createElement('dt');
      dt.className = 'cb-hotkey-row__keys';
      dt.textContent = item.keys;

      const dd = document.createElement('dd');
      dd.className = 'cb-hotkey-row__desc';
      dd.textContent = item.description;

      row.append(dt, dd);
      list.appendChild(row);
    }
    section.appendChild(list);
    grid.appendChild(section);
  }

  // Explicit Counter-Battery Cyan Ring clarification required by #39 AC5 & ADR-0002
  const callout = document.createElement('div');
  callout.className = 'cb-hotkey-callout';
  callout.dataset.hotkeyRingNote = 'true';

  const calloutTitle = document.createElement('div');
  calloutTitle.className = 'cb-hotkey-callout__title';
  calloutTitle.textContent = `Counter-Battery Cyan Ring (${CLASS_PROFILES.map((p) => `${p.scootClearanceDistanceMeters} m ${p.displayName}`).join(' / ')})`;

  const calloutBody = document.createElement('p');
  calloutBody.className = 'cb-hotkey-callout__body';
  calloutBody.textContent =
    'The zero-fill cyan ring centered on your firing coordinate marks the ≥50% Movement Budget distance needed to reset Counter-Battery Lock (Lock Reset ✓) before your next shot. It does not guarantee escape from the opponent’s randomly offset Origin Zone, which remains hidden under Fog of War.';

  callout.append(calloutTitle, calloutBody);

  panel.append(header, grid, callout);
  overlayEl.appendChild(panel);

  return {
    triggerBtnEl,
    overlayEl,

    update(hudState: HudState): void {
      const open = handlers.onToggleHotkeyOverlay
        ? hudState.hotkeyOverlayOpen
        : localFallbackOpen || hudState.hotkeyOverlayOpen;
      overlayEl.hidden = !open;
      triggerBtnEl.setAttribute('aria-expanded', open ? 'true' : 'false');
      triggerBtnEl.dataset.active = open ? 'true' : 'false';
    },

    dispose(): void {
      triggerBtnEl.remove();
      overlayEl.remove();
    },
  };
}
