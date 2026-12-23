import type { HudHandlers, HudState } from '../contracts/client';
import {
  unitDisplayName,
  type DifficultyPreset,
  type FactionSide,
  type MatchOutcome,
} from '../contracts/sim';

export interface MatchEndModalView {
  readonly modalEl: HTMLElement;
  readonly showSummaryPillEl: HTMLButtonElement;
  update(hudState: HudState): void;
  dispose(): void;
}

type ViewerMatchResult = 'victory' | 'defeat' | 'draw';

function resolveViewerResult(outcome: MatchOutcome, viewerSide: FactionSide): ViewerMatchResult {
  if (outcome.winner === null) return 'draw';
  return outcome.winner === viewerSide ? 'victory' : 'defeat';
}

function outcomeCopy(result: ViewerMatchResult): { title: string; subtitle: string } {
  switch (result) {
    case 'victory':
      return { title: 'Victory', subtitle: 'Enemy Battery Annihilated' };
    case 'defeat':
      return { title: 'Defeat', subtitle: 'Friendly Battery Annihilated' };
    case 'draw':
      return { title: 'Draw', subtitle: 'Mutual Battery Annihilation' };
  }
}

function createStatCell(
  key: string,
  labelText: string,
): { row: HTMLElement; valueEl: HTMLSpanElement } {
  const row = document.createElement('div');
  row.className = 'cb-match-stat';
  const label = document.createElement('span');
  label.className = 'cb-match-stat__label';
  label.textContent = labelText;
  const valueEl = document.createElement('span');
  valueEl.className = 'cb-match-stat__value';
  valueEl.dataset.matchStat = key;
  row.append(label, valueEl);
  return { row, valueEl };
}

export function createMatchEndModal(handlers: HudHandlers): MatchEndModalView {
  let latestDifficulty: DifficultyPreset = 'standard';

  const modalEl = document.createElement('div');
  modalEl.className = 'cb-match-end-backdrop';
  modalEl.dataset.matchEndModal = 'true';
  modalEl.hidden = true;

  const dialog = document.createElement('section');
  dialog.className = 'cb-match-end-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');

  const titleEl = document.createElement('h2');
  titleEl.className = 'cb-match-end__title';
  titleEl.dataset.matchEndTitle = 'true';

  const subtitleEl = document.createElement('p');
  subtitleEl.className = 'cb-match-end__subtitle';

  const statsGrid = document.createElement('div');
  statsGrid.className = 'cb-match-end__stats';
  statsGrid.dataset.matchStats = 'true';

  const turnsCell = createStatCell('turns', 'Turns Elapsed');
  const shotsCell = createStatCell('shots', 'Shots Fired');
  const hitsCell = createStatCell('hits', 'Hits');
  const cratersCell = createStatCell('craters', 'Craters Carved');
  const survivorsCell = createStatCell('survivors', 'Surviving Units');
  const seedCell = createStatCell('seed', 'Match Seed');

  statsGrid.append(
    turnsCell.row,
    shotsCell.row,
    hitsCell.row,
    cratersCell.row,
    survivorsCell.row,
    seedCell.row,
  );

  const actions = document.createElement('div');
  actions.className = 'cb-match-end__actions';

  const newMatchBtn = document.createElement('button');
  newMatchBtn.type = 'button';
  newMatchBtn.className = 'cb-btn cb-btn--primary';
  newMatchBtn.dataset.hudAction = 'new-match';
  newMatchBtn.textContent = 'New Match';
  newMatchBtn.addEventListener('click', () => handlers.onNewMatch(latestDifficulty));

  const inspectBtn = document.createElement('button');
  inspectBtn.type = 'button';
  inspectBtn.className = 'cb-btn cb-btn--end-turn';
  inspectBtn.dataset.hudAction = 'inspect-battlefield';
  inspectBtn.textContent = 'Inspect Battlefield';
  inspectBtn.addEventListener('click', () => handlers.onToggleInspect());

  const setupBtn = document.createElement('button');
  setupBtn.type = 'button';
  setupBtn.className = 'cb-btn cb-btn--end-turn';
  setupBtn.dataset.hudAction = 'change-difficulty';
  setupBtn.textContent = 'Difficulty & Seed';
  setupBtn.addEventListener('click', () => handlers.onOpenMatchStart?.());

  actions.append(newMatchBtn, setupBtn, inspectBtn);
  dialog.append(titleEl, subtitleEl, statsGrid, actions);
  modalEl.appendChild(dialog);

  const showSummaryPillEl = document.createElement('button');
  showSummaryPillEl.type = 'button';
  showSummaryPillEl.className = 'cb-show-summary-pill';
  showSummaryPillEl.dataset.hudAction = 'show-summary';
  showSummaryPillEl.textContent = 'Show Summary';
  showSummaryPillEl.hidden = true;
  showSummaryPillEl.addEventListener('click', () => handlers.onToggleInspect());

  return {
    modalEl,
    showSummaryPillEl,

    update(hudState: HudState): void {
      latestDifficulty = hudState.difficulty;
      const outcome = hudState.matchOutcome;
      if (!outcome) {
        modalEl.hidden = true;
        showSummaryPillEl.hidden = true;
        delete modalEl.dataset.matchResult;
        return;
      }

      const resultKind = resolveViewerResult(outcome, hudState.viewerSide);
      const copy = outcomeCopy(resultKind);
      modalEl.dataset.matchResult = resultKind;
      titleEl.textContent = copy.title;
      subtitleEl.textContent = copy.subtitle;

      const { stats } = outcome;
      const viewerStats = stats.bySide[hudState.viewerSide];
      turnsCell.valueEl.textContent = String(stats.turnsElapsed);
      shotsCell.valueEl.textContent = String(viewerStats.shotsFired);
      hitsCell.valueEl.textContent = String(viewerStats.hits);
      cratersCell.valueEl.textContent = String(stats.cratersCarved);
      seedCell.valueEl.textContent = String(stats.seed);
      survivorsCell.valueEl.textContent =
        viewerStats.survivingUnits.length > 0
          ? viewerStats.survivingUnits
              .map(
                (u) => `${unitDisplayName(u.id, u.unitClass)} (${u.hp}/${u.maxHp} HP)`,
              )
              .join(', ')
          : 'None';

      const inspecting = hudState.inspectingBattlefield;
      modalEl.hidden = inspecting;
      showSummaryPillEl.hidden = !inspecting;
    },

    dispose(): void {
      modalEl.remove();
      showSummaryPillEl.remove();
    },
  };
}
