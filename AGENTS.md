# Counter-Battery

Browser-based 3D turn-based artillery duel (Vite + strict TypeScript + vanilla Three.js + DOM/CSS HUD + Vitest).

## Sources of truth

- **Spec**: GitHub issue #20 (`Spec: Counter-Battery v1 MVP`), now closed: v1 is complete and all its sub-issues are merged. It stays the reference for v1 behaviour.
- **Roadmap**: GitHub issue #58 (`Roadmap: Post-v1 gameplay, feel, payoff and design`). Its sub-issues are the current tickets, with native GitHub blocking edges.
- **Domain language**: `GLOSSARY.md`. **Decisions**: `docs/adr/` (ADR-0001 fog of war, ADR-0002 manual counter-battery, ADR-0003 module seams, ADR-0004 audio module and playback cues, ADR-0005 side-neutral MatchEngine and external AI, ADR-0006 Battery Command Pips and Manual Reload, ADR-0007 physical Counter-Battery Radar and Battery Silenced).
- `DESIGN.md` is a superseded historical draft. Do not implement from it.

## Picking up work

Take the first open sub-issue of #58 that is labelled `ready-for-agent`, has no open blockers, and has no assignee, following the track order listed in the #58 body. #58 itself is the roadmap, not a ticket. Sub-issues labelled `needs-triage`, `ready-for-human` or `wayfinder:grilling`, or titled `Parked:`, are not agent tickets.

## Commands

- `npm ci` to install, `npm run dev` to run locally.
- `npm run typecheck`, `npm test`, `npm run build`, `npm run balance:check` before opening a PR.
- `npm run balance:check` plays the cells behind `scripts/balance/targets.ts` and fails when a number leaves its band (issue #122, about 3 minutes on 4 cores). CI runs it on every PR. `docs/balance/README.md` explains bands, goals and seed counts.
  - A mechanic or balance PR that means to move a number updates `targets.ts` in the same PR and lists the change in the PR body; the owner accepts it by merging. If you did not mean to move it, fix the change, never the band or the seeds.
  - A PR that reaches a `goal` tightens the `band` to it.
  - The `Nightly playtest` workflow checks the same targets on other, larger seed sets, lists the worst seeds and runs `test:e2e:playtest`. Do not tune on its seeds (100001 and up).
- `npm run balance` runs the headless balance harness (`scripts/balance/`, issue #57): scripted player profiles vs. the Fair AI through the public `src/sim` seam. Deterministic for a seed set, about 25 s by default, not part of `npm test`. Candidate constant sets are applied at runtime via `--ruleset`/`--overrides`; never change `src/contracts/sim.ts` defaults from it without the owner's sign-off.
  - `--mode ai-vs-ai` plays the Fair AI against itself instead. Pick difficulties with `--matchup veteran:standard,...`, and add `--swap-sides` whenever you quote a win rate, so that the opening turn and the side of the Battlefield cancel out. A win rate needs about 800 matches to be good to ±3.5 points.
  - `--audit` adds the three worst seeds of each cell (quiet run, length, endgame drag) with a round-by-round digest.
  - `--bot <name>` plays registered bots, `--list-bots` lists them. A ticket that adds a mechanic registers exploit bots for it in `scripts/balance/bots.ts`, which documents the interface. The three scooting bots are the fixed reference: never change how they play.
- `npm run test:e2e` runs the Playwright headless-Chromium WebGL smoke test (`e2e/`, separate from Vitest; CI runs it as its own job after `build`). It builds and serves the app on port 5174. Always enter an explicit seed in e2e flows; do not rely on the blank Match-Start seed default. Set `PW_CHROMIUM_PATH` to reuse a preinstalled Chromium instead of `npx playwright install chromium`.
- `npm run test:e2e:playtest` plays five full rounds in the same headless Chromium and checks for errors and leaked GPU buffers (issue #121). It takes a few minutes and only the nightly workflow runs it; run it after changing the turn flow, the HUD or the renderer.
- `tests/app/playtest-soak.test.ts` (part of `npm test`) plays whole matches through the real coordinator and HUD with a scripted bot. Extend it when a ticket adds a player action.
- `?fixture=audio` (dev or preview server) opens the audio soundboard (issue #60): one button per procedural sound, driven by the same playback cues, engine and settings store as a match. Tune sounds in `src/audio/sounds.ts`.
- `npm run check:seams` runs only the ADR-0003 import-seam guardrail (`sim`, `render`, `ui`, `app`, `audio`, `contracts`; ADR-0004 adds `audio`). Never weaken it to make a change pass.

## Git & PR workflow

- **Conventional Commits**: Use [Conventional Commits](https://www.conventionalcommits.org/) for all commit messages (e.g., `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, with an optional scope like `feat(sim): ...`).
- **Pull Requests for ticket changes**: Whenever completing a ticket that includes repository changes, work on a branch and open a Pull Request against `main` referencing the ticket rather than committing directly to `main`.
- **Green CI before merge**: Wait for the `CI` GitHub Actions checks (`typecheck`, `test`, `build`, the `e2e` smoke-test job, and `balance`) to pass before merging a PR.

## Agent skills

### Issue tracker

Issues and specs are tracked as GitHub Issues on `NullCoderException/counter-battery` via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
