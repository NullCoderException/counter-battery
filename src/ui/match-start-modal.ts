import type { HudHandlers, HudState } from '../contracts/client';
import {
  AI_DIFFICULTY_PRESETS,
  DEFAULT_DIFFICULTY_PRESET,
  type DifficultyPreset,
} from '../contracts/sim';

export interface MatchStartModalView {
  readonly modalEl: HTMLDivElement;
  readonly difficultyPillEl: HTMLButtonElement;
  update(hudState: HudState): void;
  dispose(): void;
}

const PRESET_ORDER: readonly DifficultyPreset[] = ['recruit', 'standard', 'veteran'];

/** Describes each opponent's character, not its rules or tuning, so the copy survives balance changes. */
const PRESET_SUMMARIES: Readonly<Record<DifficultyPreset, string>> = {
  recruit:
    'A forgiving opponent. Its aim is rough and it lets mistakes slide while you learn the ropes.',
  standard:
    'A balanced tactical duel. It shoots well, thinks ahead and makes you earn every hit.',
  veteran:
    'A relentless counter-battery hunter. It reads your moves and punishes any hesitation.',
};

function parseOptionalSeed(raw: string): number | string | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (/^-?\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  return trimmed;
}

/**
 * Match-Start modal allowing the player to choose `Recruit`, `Standard` (default), or
 * `Veteran` AI Commander difficulty (locked for the match) and an optional deterministic seed,
 * paired with a compact top-left locked-difficulty badge that can reopen the modal for a new match.
 */
export function createMatchStartModal(handlers: HudHandlers): MatchStartModalView {
  let selectedDifficulty: DifficultyPreset = DEFAULT_DIFFICULTY_PRESET;
  let wasOpen = false;

  const difficultyPillEl = document.createElement('button');
  difficultyPillEl.type = 'button';
  difficultyPillEl.className = 'cb-hud-difficulty-pill';
  difficultyPillEl.dataset.hudDifficulty = DEFAULT_DIFFICULTY_PRESET;
  difficultyPillEl.dataset.hudAction = 'open-match-start';
  difficultyPillEl.title = 'AI Difficulty (locked for this match) — click to start a New Match';
  difficultyPillEl.addEventListener('click', () => {
    handlers.onOpenMatchStart?.();
  });

  const modalEl = document.createElement('div');
  modalEl.className = 'cb-match-start-backdrop';
  modalEl.dataset.matchStartModal = 'true';
  modalEl.hidden = true;

  const dialog = document.createElement('section');
  dialog.className = 'cb-match-start-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', 'Start Counter-Battery Match');

  const kicker = document.createElement('div');
  kicker.className = 'cb-match-start__kicker';
  kicker.textContent = '3D Turn-Based Artillery Duel';

  const title = document.createElement('h1');
  title.className = 'cb-match-start__title';
  title.textContent = 'COUNTER-BATTERY';

  const subtitle = document.createElement('p');
  subtitle.className = 'cb-match-start__subtitle';
  subtitle.textContent =
    'Symmetric Fog of War · Manual Counter-Battery Radar · Shoot-and-Scoot. The AI operates strictly on its own Faction View.';

  const presetSection = document.createElement('div');
  presetSection.className = 'cb-match-start__presets';
  presetSection.setAttribute('role', 'radiogroup');
  presetSection.setAttribute('aria-label', 'AI Commander Difficulty');

  const optionBtns = new Map<DifficultyPreset, HTMLButtonElement>();

  const syncSelectedButtons = (): void => {
    for (const [preset, btn] of optionBtns.entries()) {
      const active = preset === selectedDifficulty;
      btn.dataset.selected = active ? 'true' : 'false';
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    }
  };

  for (const preset of PRESET_ORDER) {
    const cfg = AI_DIFFICULTY_PRESETS[preset];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cb-difficulty-card';
    btn.setAttribute('role', 'radio');
    btn.dataset.difficultyOption = preset;

    const head = document.createElement('div');
    head.className = 'cb-difficulty-card__head';

    const name = document.createElement('span');
    name.className = 'cb-difficulty-card__name';
    name.textContent = cfg.label;
    head.appendChild(name);

    if (preset === DEFAULT_DIFFICULTY_PRESET) {
      const defTag = document.createElement('span');
      defTag.className = 'cb-difficulty-card__tag';
      defTag.textContent = 'Default';
      head.appendChild(defTag);
    }

    const desc = document.createElement('div');
    desc.className = 'cb-difficulty-card__desc';
    desc.textContent = PRESET_SUMMARIES[preset];

    btn.append(head, desc);
    btn.addEventListener('click', () => {
      selectedDifficulty = preset;
      syncSelectedButtons();
    });

    optionBtns.set(preset, btn);
    presetSection.appendChild(btn);
  }
  syncSelectedButtons();

  const seedRow = document.createElement('div');
  seedRow.className = 'cb-match-start__seed-row';

  const seedLabel = document.createElement('label');
  seedLabel.className = 'cb-match-start__seed-label';
  seedLabel.textContent = 'Battlefield Seed';

  const seedControls = document.createElement('div');
  seedControls.className = 'cb-match-start__seed-controls';

  const seedInput = document.createElement('input');
  seedInput.type = 'text';
  seedInput.className = 'cb-match-start__seed-input';
  seedInput.dataset.matchStartSeed = 'true';
  seedInput.placeholder = 'Numeric or text seed (optional)';
  seedInput.setAttribute('aria-label', 'Battlefield Seed');

  const randomSeedBtn = document.createElement('button');
  randomSeedBtn.type = 'button';
  randomSeedBtn.className = 'cb-btn cb-btn--secondary cb-match-start__rand-btn';
  randomSeedBtn.dataset.hudAction = 'randomize-seed';
  randomSeedBtn.textContent = 'Random Seed';
  randomSeedBtn.addEventListener('click', () => {
    const nextRand = Math.floor(100000 + Math.random() * 899999);
    seedInput.value = String(nextRand);
  });

  seedControls.append(seedInput, randomSeedBtn);
  seedRow.append(seedLabel, seedControls);

  const lockNote = document.createElement('div');
  lockNote.className = 'cb-match-start__note';
  lockNote.textContent = 'AI difficulty locks for the duration of the match.';

  const actions = document.createElement('div');
  actions.className = 'cb-match-start__actions';

  const startBtn = document.createElement('button');
  startBtn.type = 'button';
  startBtn.className = 'cb-btn cb-btn--primary cb-match-start__submit';
  startBtn.dataset.hudAction = 'start-match';
  startBtn.textContent = 'Start Match';
  startBtn.addEventListener('click', () => {
    handlers.onNewMatch(selectedDifficulty, parseOptionalSeed(seedInput.value));
  });

  actions.appendChild(startBtn);
  dialog.append(kicker, title, subtitle, presetSection, seedRow, lockNote, actions);
  modalEl.appendChild(dialog);

  return {
    modalEl,
    difficultyPillEl,

    update(hudState: HudState): void {
      const cfg = AI_DIFFICULTY_PRESETS[hudState.difficulty];
      difficultyPillEl.dataset.hudDifficulty = hudState.difficulty;
      difficultyPillEl.textContent = `AI: ${cfg.label}`;
      difficultyPillEl.disabled = hudState.playbackPhase !== 'idle';

      const isOpen = hudState.matchStartOpen;
      if (isOpen && !wasOpen) {
        selectedDifficulty = hudState.difficulty;
        syncSelectedButtons();
      }
      wasOpen = isOpen;
      modalEl.hidden = !isOpen;
    },

    dispose(): void {
      difficultyPillEl.remove();
      modalEl.remove();
    },
  };
}
