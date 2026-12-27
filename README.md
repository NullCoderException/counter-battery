# Counter-Battery

[![Play Live](https://img.shields.io/badge/Play-GitHub%20Pages-e76f51?logo=githubpages&logoColor=white)](https://nullcoderexception.github.io/counter-battery/)
[![CI](https://github.com/NullCoderException/counter-battery/actions/workflows/ci.yml/badge.svg)](https://github.com/NullCoderException/counter-battery/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![Three.js](https://img.shields.io/badge/Three.js-3D%20Diorama-000000?logo=threedotjs&logoColor=white)
![Web Audio](https://img.shields.io/badge/Audio-Procedural%20Web%20Audio-2a9d8f)

**Hunt an invisible enemy Battery with radar math, wind, and terrain — then scoot before they return the favor.**

Counter-Battery is a browser-based 3D turn-based modern artillery duel built with **Three.js**, **strict TypeScript**, and **zero-asset procedural Web Audio**. Every match plays out on a deformable tabletop diorama under **symmetric Fog of War**: you never see living enemy Units, and neither does the AI.

**[Play in your browser →](https://nullcoderexception.github.io/counter-battery/)** *(live build from `main`)*

![Counter-Battery 3D diorama showing an MLRS trajectory arcing over a central ridge toward enemy radar Origin Zones](./docs/images/battlefield-counter-battery.png)

*An MLRS sighting over the central ridge onto a tightened enemy `MLRS · L3` Origin Zone and `HEAVY` Impact Contact while wind pushes across the valley.*

---

## Quick Start

Play immediately at **[nullcoderexception.github.io/counter-battery](https://nullcoderexception.github.io/counter-battery/)**, or run locally (requires Node.js — CI runs Node 26 — and a WebGL-capable browser):

```sh
git clone https://github.com/NullCoderException/counter-battery.git
cd counter-battery
npm ci
npm run dev
```

Open the local URL Vite prints, choose an AI difficulty (**Recruit**, **Standard**, or **Veteran**) and an optional seed, and click **Start Match**. Press **`?`** or **`H`** in-game at any time for the hotkey cheat-sheet.

---

## How It Plays

Each side commands a three-Unit **Battery** (one **Howitzer**, one **MLRS** and one unarmed **Radar Truck**) across opposite sides of a 256 m × 256 m battlefield. The objective is **Battery Silenced**: reduce both opposing guns to `0 HP`. The Radar Truck does not have to die, but killing it wrecks the enemy's aim.

Each turn your Battery gets **three Command Pips** (`◆ ◆ ◆`) to spend on any of its Units, in any order:

| Order | Cost | Rule |
| :--- | :--- | :--- |
| **Fire Action** | Howitzer `1 ◆`, MLRS `2 ◆` | At most one per Unit per turn. The Howitzer fires two shells, the MLRS a six-rocket Salvo |
| **Scoot** | `1 ◆` | Buys one full **Movement Budget**, split freely before and after firing. Driving on what is left of it costs `0 ◆` |
| **Manual Reload** | `1 ◆` | Refills an empty MLRS rack. If it has not fired this turn, the same Pip also buys it a Movement Budget |
| **High-Gain Overclock** | `1 ◆` | At most once per turn. The Radar Truck tightens every Origin Zone from the enemy's next turn, and shows the enemy roughly where it stands |

So a turn is a choice. A Salvo and a Scoot take the whole turn. The Howitzer shoots and gets clear for two Pips, and the third reloads the MLRS, moves another Unit or Overclocks the radar. Firing both guns puts everything in the air and leaves both where the enemy's radar just saw them. `Reload + Salvo` lets an empty MLRS shoot and still drive clear, but the Howitzer sits the turn out. The turn ends when you end it, and unspent Pips are lost.

### The Three-Unit Battery

| Spec | Howitzer (155mm) | MLRS (Rocket Artillery) | Radar Truck |
| :--- | :--- | :--- | :--- |
| **Role** | Armored precision sniper | Fast, fragile area saturation | Unarmed eyes of the Battery |
| **Hit Points** | `120 HP` | `85 HP` | `55 HP` |
| **Ordnance** | Two `155mm HE Shells`, `0.6 s` apart and close together | 6-rocket ripple **Salvo** (with angular dispersion) | None |
| **Reload** | None (fires every turn) | **Manual Reload** (`1 ◆`) after every Salvo, with a free Scoot before it fires | None |
| **Movement Budget** | `18 m` | `28 m` | `36 m` |
| **Lock-Reset Ring (`50%`)** | `9 m` | `14 m` | `18 m` |
| **Wind Sensitivity** | `1.0×` | `1.5×` | None |
| **Radar Signature (Base Origin Zone)** | Low — `36 m` radius | High — `15 m` radius | Silent, or `36 m` radius when it Overclocks |
| **Damage (Direct / Splash)** | `60` / `50–8` (`18 m` radius) per shell | `28` / `24–6` (`13 m` radius) per rocket | None |
| **Crater Size** | `7.0 m` bowl, `2.0 m` deep | `4.5 m` bowl, `1.1 m` deep | None |

### Symmetric Fog of War & Counter-Battery Radar

You never see a living opposing Unit on the terrain — only its **Destroyed** wreck once it hits `0 HP`. Opposing muzzle flashes and launch arcs are masked too; incoming fire appears only during its final terminal descent window, paired with an incoming whistle that spans exactly what you see.

Instead, the duel runs on **Battlefield Intel** that visibly ages across opposing turns (**Fresh** `0`, **Aging** `1–2`, **Stale** `3+`):

- **Deployment Zone**: A coarse `60 m` starting region showing roughly where the enemy Battery deployed. Cleared as soon as you capture counter-battery intel.
- **Origin Zone**: Every **Fire Action** emits a **Radar Signature**, plotting a randomly offset circle on the opponent's map that is guaranteed to contain the true launch point and is tagged by Unit class.
- **Counter-Battery Lock**: Fire again from the same spot without clearing your friendly cyan scoot-clearance ring (`≥ 50%` of Movement Budget) and the enemy's Origin Zone tightens progressively: **`L1` (`100%`) → `L2` (`65%`) → `L3` (`40%`)**, down to a `6 m` radius.
- **Radar Masking**: Fire from behind high ground and the enemy's Origin Zone comes out up to `1.5×` wider. Your Unit cards and the Scoot preview grade every spot **Exposed**, **Partial** or **Masked**. Cover does not help while the enemy is Overclocking.
- **Chaff**: The Howitzer carries `2` Chaff rounds a match. Fire one over your own guns (`C` switches between **HE** and **Chaff**) and it leaves a `38 m` **Chaff Cloud** for the rest of the turn and your next two: Origin Zones of shots fired inside it come out `2×` wider, even while the enemy is Overclocking. It costs `1 ◆`, does no damage and leaves the Howitzer its **Fire Action** for the turn, so Chaff, shells and a Scoot fit in one turn. It still gives the Howitzer away like a shot, and **Counter-Battery Lock** steps at most once per Unit per turn (so `Chaff → HE` on Turn 1 stays at `L1`), while the enemy sees the cloud too. Cover, Chaff and Acoustic Fallback together never widen a zone beyond `2×`.
- **Radar Truck**: Your **Counter-Battery Radar** is a real, hidden Unit. It listens for free and in silence while it stands. Spend `1 ◆` on a **High-Gain Overclock** and the enemy's next-turn Origin Zones shrink to `55%` (down to `40%` as the truck stands up to `15 m` above the mean ground), but the enemy gets a magenta **EM Origin Zone** around your truck.
- **Acoustic Fallback**: Lose the truck and you are down to sound ranging. Every enemy Origin Zone comes out `1.65×` wider and Counter-Battery Lock no longer tightens it.
- **Impact Contact**: Scoring damage against a hidden Unit pins a static marker to the blast point with a qualitative hit band (**Direct Hit**, **Heavy Splash**, or **Light Splash**) — never exact enemy HP, the class of the Unit you hit, or a hull-snapped icon.

```mermaid
flowchart LR
    A["1. Three Command Pips (◆ ◆ ◆) for the Battery"] --> B["2. Aim & Fire, 1 ◆ or 2 ◆ (Wind + Ridge Clearance)"]
    B --> C["Radar Signature Emitted (Offset Origin Zone)"]
    B --> D{"Confirmed Hit?"}
    D -- "Yes" --> E["Static Impact Contact (Direct / Heavy / Light)"]
    D -- "0 HP" --> F["Destroyed Wreck Revealed Permanently"]
    C --> G["3. Post-Fire Scoot, 1 ◆ (Clear Cyan 50% Ring)"]
    G -- "Cleared" --> H["Lock Reset ✓ (Next Shot Resets to L1)"]
    G -- "Stayed Put" --> I["Counter-Battery Lock Tightens (L1 → L2 → L3)"]
```

![Howitzer in Scoot mode showing the terrain-weighted Movement Budget footprint and Lock Reset clearance ring](./docs/images/shoot-and-scoot.png)

*Shoot-and-Scoot in action: the cyan footprint maps reachable terrain (accounting for slopes and craters), while the dashed inner ring marks the `≥ 50%` distance required for `Lock Reset ✓`.*

---

## Key Features

- **Deformable Crater Terrain**: Every impact carves a permanent **Crater** (bowl + raised rim) directly into the 128×128 heightmap mesh. Disturbed crater ground costs **`1.75×`** Movement Budget, slopes steeper than **`32°`** block movement, and heavy cratering can leave a Unit **Pinned** in place (still able to aim and fire, unable to Scoot).
- **Hybrid Aiming & Tactical Map Pins**: Click or drag on the 3D terrain to rough in Azimuth and Power, hold `Shift` and drag vertically to bend Elevation over ridges, fine-tune with keyboard nudges, toggle a **Ghost Arc** (`G`) or reload your previous shot (`L`), and drop up to 12 chalk **Map Pins** (`P`) to bracket targets and track deductions.
- **Shifting Wind & Ballistics**: Wind shifts organically between turns, rendered via the live Wind Compass and 3D wind streaks across the diorama. MLRS rockets drift `1.5×` harder than 155mm Howitzer shells.
- **Procedural Battlefields & Lighting Moods**: Seeded `sfc32` generation builds three terrain archetypes (*Central Ridge & Passes*, *Twin Ridges & Valley*, *Rolling Highlands*) validated by automated spawn-fairness invariants (elevation parity, muzzle clearance, scoot area, and escape routes). Each seed also picks a cosmetic **Lighting Mood** (*Clear day*, *Overcast morning*, or *Golden dusk*) that shifts sun, shadows, and backdrop without affecting simulation determinism or intel color legibility.
- **Fair AI Commander (Zero Cheating)**: The AI operates through the exact same public `MatchEngine` port and filtered `FactionView` as a human player — it literally cannot read hidden Unit positions. Three locked difficulty presets scale from loose aim and short probe memory (**Recruit**), through an opponent that expects you to Scoot, matches its weapon to the target and notices when you spent all your Command Pips firing (**Standard**), to **Veteran**, which aims far tighter, almost always keeps a Pip to Scoot away, and reads a suspiciously wide Origin Zone as a shot from behind a ridge. Standard and Veteran hunt your MLRS first, Scoot into cover, and go after a Radar Truck that has just Overclocked. All three plan their three Command Pips as a whole turn, weighing what a shot or a Manual Reload is worth against the Units it would leave exposed.
- **Post-Match Reveal & Turn Scrubber**: Once a match ends, switch on **Reveal** inside *Inspect Battlefield* to inspect the **Revealed History**: every enemy Unit's final position, both sides' Scoot tracks, every impact point, how both sides spent their Command Pips, every Overclock and lost Radar Truck, the per-turn damage log, your **Closest Miss** to each enemy Unit, and a **Reveal Step** turn scrubber to replay ground truth turn by turn.
- **Zero-Asset Procedural Web Audio**: Every sound — 155mm discharge, MLRS ripple ignition, distance-attenuated explosions, terminal incoming whistle, counter-battery audio cues, radio clicks, scoot engines, and interface clicks — is synthesized on the fly with Web Audio oscillators and filtered noise, driven purely by player-visible playback cues so sound can never leak Fog of War.

---

## Controls

| Category | Input | Action |
| :--- | :--- | :--- |
| **Camera** | `RMB Drag` / `Opt+LMB` / Off-Map Drag | Free 3D camera orbit |
| | `Scroll Wheel` | Zoom in / out |
| | `1` / `2` / `3` | Sector Bookmarks (Friendly / Valley / Target) |
| | Click Enemy Intel Strip | Focus camera on Origin Zone, Impact Contact, or Wreck |
| | `Esc` / Drag | Release cinematic shot camera |
| **Battery & Scoot** | `Tab` / Click Card or Hull | Select friendly Howitzer, MLRS or Radar Truck |
| | `M` | Toggle Aim / Scoot mode |
| | `P` | Toggle Pin mode (place or remove chalk map pins) |
| | `LMB` inside Cyan Footprint | Scoot selected Unit (`1 ◆`, or `0 ◆` on budget already bought) |
| | `R` / **Reload** | Manual Reload of an empty MLRS rack (`1 ◆`), with a free Scoot if it has not fired this turn |
| | `O` / **Overclock** | High-Gain Overclock of the Radar Truck (`1 ◆`, once per turn) |
| **Aim & Fire** | `LMB` Click / Drag on Terrain | Rough-in Azimuth & Power to ground point |
| | `Shift + LMB Drag` | Bend trajectory Elevation vertically |
| | `A / D` · `W / S` · `Q / E` | Nudge Azimuth / Elevation / Power (hold `Shift` for `0.2` fine steps) |
| | `L` / `G` | Load previous firing solution / Toggle Ghost Arc |
| | `C` / **HE**, **Chaff** | Switch what the Howitzer fires |
| | `Space` / **Fire** | Discharge two Howitzer shells (`1 ◆`) or a 6-rocket MLRS Salvo (`2 ◆`) |
| **Interface** | `?` / `H` | Toggle Hotkey Cheat-Sheet |

---

## Architecture

Counter-Battery separates simulation, rendering, UI, audio, and orchestration into six top-level modules under `src/`, wired together only through zero-dependency contracts and verified on every test run by an automated import-seam guardrail (`npm run check:seams`).

```mermaid
flowchart TD
    contracts["src/contracts/ — Zero-dep sim & client ports"]
    sim["src/sim/ — Pure headless MatchEngine & Fair AI (no DOM, no Three.js)"]
    render["src/render/ — Three.js 3D Diorama & Timeline Player"]
    ui["src/ui/ — DOM & CSS Tactical HUD"]
    audio["src/audio/ — Procedural Web Audio Synth"]
    app["src/app/ — Thin Coordinator & Session State"]

    app --> sim
    app --> render
    app --> ui
    app --> audio
    sim --> contracts
    render --> contracts
    ui --> contracts
    audio --> contracts
    app --> contracts
```

Key architectural guarantees:
- **Synchronous timelines & zero-drift terrain ([ADR-0003](./docs/adr/0003-synchronous-sim-timeline-and-module-seams.md))**: `MatchEngine` resolves turns synchronously into timestamped, launch-masked `ResolutionTimeline` scripts carrying per-impact `CraterPatch` diffs. `src/render/` animates impacts on its local clock and emits `PlaybackCue`s for HUD toasts and audio.
- **Side-neutral engine & external AI ([ADR-0005](./docs/adr/0005-side-neutral-match-engine.md))**: `MatchEngine` tracks `'north' | 'south'` with explicit-side `dispatch(side, command)` and `getIncomingTimeline(viewerSide)`. `AiCommander` lives outside the engine with its own side-salted PRNG, and static import rules block `src/sim/ai-commander.ts` from importing engine, snapshot, or history internals.
- **One leak rule across visuals and audio ([ADR-0001](./docs/adr/0001-symmetric-fog-of-war-and-masked-launches.md), [ADR-0004](./docs/adr/0004-audio-module.md))**: `src/audio/`, `src/render/`, and `src/ui/` only ever see player-projected `FactionView` snapshots and `PlaybackCue`s — nothing can sound louder, flash differently, or react because a hidden enemy moved or took damage.

---

## Development & Testing

| Command | Purpose |
| :--- | :--- |
| `npm ci` | Install exact dependencies |
| `npm run dev` | Start Vite local dev server |
| `npm run typecheck` | Strict TypeScript checks across app and headless sim (`tsconfig.sim.json`) |
| `npm test` | Run Vitest unit, integration, and import-seam guardrail suites |
| `npm run check:seams` | Run only the ADR-0003 / ADR-0004 / ADR-0005 static import-seam test |
| `npm run build` | Typecheck + production Vite bundle |
| `npm run test:e2e` | Playwright headless-Chromium WebGL smoke test (separate from Vitest) |
| `npm run test:e2e:playtest` | Five full rounds in headless Chromium, checking for errors and leaked GPU buffers (a few minutes, run nightly) |
| `npm run balance` | Headless scripted-player vs. Fair AI balance harness (separate from Vitest) |
| `npm run balance:check` | Balance gate: fails when a number in `scripts/balance/targets.ts` leaves its band (about 3 minutes) |

### Dev Fixtures & Audio Soundboard

Append `?fixture=<name>` to the dev or preview URL to jump straight into a deterministic scene:

- `?fixture=audio` — Standalone procedural Web Audio soundboard (one button per sound, driven by the same cues, engine, and persisted settings store as a match; tune recipes in `src/audio/sounds.ts`).
- `?fixture=counter-battery-radar` — Mid-match state with `L2` Howitzer and `L3` MLRS Origin Zones, an EM Origin Zone, an Impact Contact, and a friendly cyan scoot-clearance ring.
- `?fixture=fog-of-war-contacts` — Multi-contact hit-band showcase (`Direct`, `Heavy`, `Light`).
- `?fixture=chaff` — A fresh friendly Chaff Cloud over your guns and an enemy one in its last turn (combine with `&seed=42`).
- `?fixture=three-unit-battery` — Match with three Units a side, including two of one class (combine with `&seed=42`).
- `?fixture=central-ridge`, `?fixture=twin-ridges`, `?fixture=rolling-highlands` — Specific terrain archetypes (combine with `&seed=42`).

### Headless Balance Harness

`npm run balance` drives scripted player profiles against the Fair AI through the public `src/sim` seam and reports win/draw/loss rates, match length, contact rates, damage per turn, AI held-fire breakdowns, how each side spent its Command Pips, quiet runs (longest stretch of rounds with no HP loss), no-fire turns, and Fire Actions by Unit class per difficulty. A second table gives the shape of the matches: first blood, endgame drag, and what each side did with its turns.

```sh
npm run balance -- --list-rulesets
npm run balance -- --matches 20 --difficulty standard,veteran
npm run balance -- --mode ai-vs-ai --swap-sides --matches 20   # the Fair AI against itself
npm run balance -- --matches 20 --audit                        # plus the worst seeds of each cell
```

See the option reference at the top of [scripts/balance/main.ts](./scripts/balance/main.ts) and historical balance reports in [docs/balance/](./docs/balance/). [How balance is checked](./docs/balance/README.md) covers the pull-request gate, the nightly playtest and the targets both read.

### E2E Smoke Test & CI

`npm run test:e2e` builds the app, serves it with `vite preview` on port `5174`, and drives headless Chromium with SwiftShader WebGL: it starts a seeded match from the Match-Start modal, fires a Howitzer shot, resolves an AI turn, mounts every `?fixture=` route, and exercises the `?fixture=audio` soundboard, failing on any `pageerror`, `console.error`, or HTTP `4xx`/`5xx`. Install Chromium once with `npx playwright install --with-deps chromium`, or point `PW_CHROMIUM_PATH` at an existing Chrome/Chromium binary.

GitHub Actions CI ([.github/workflows/ci.yml](./.github/workflows/ci.yml)) runs `typecheck`, `test`, and `build` on every PR and push to `main`, followed by the Playwright `e2e` job, with the balance gate alongside; CI must be green before merge. A second workflow ([playtest-nightly.yml](./.github/workflows/playtest-nightly.yml)) repeats the balance check on other seeds every night and plays five rounds in a real browser.

### Deployment

Every push to `main` that passes CI is published to GitHub Pages by the `deploy` job in the same workflow, using the build the smoke test ran against. This needs **Settings → Pages → Source** set to **GitHub Actions** (a one-time step). The Vite `base` is relative (`./`), so the build works under the `/counter-battery/` path as well as at a domain root.

---

## Project Docs & Roadmap

- **Domain Language**: [GLOSSARY.md](./GLOSSARY.md) — canonical terminology for the ruleset and simulation.
- **Architecture Decision Records**: [docs/adr/](./docs/adr/)
  - [ADR-0001](./docs/adr/0001-symmetric-fog-of-war-and-masked-launches.md) — Symmetric Fog of War and masked launch origins
  - [ADR-0002](./docs/adr/0002-manual-intel-counter-battery.md) — Manual intel-driven counter-battery without offset leakage
  - [ADR-0003](./docs/adr/0003-synchronous-sim-timeline-and-module-seams.md) — Synchronous simulation timeline and module-seam topology
  - [ADR-0004](./docs/adr/0004-audio-module.md) — Audio as a fifth client module driven by playback cues
  - [ADR-0005](./docs/adr/0005-side-neutral-match-engine.md) — Side-neutral `MatchEngine` contract and external Fair AI commander
  - [ADR-0006](./docs/adr/0006-battery-command-pips.md) — Battery Command Pips and Manual Reload
  - [ADR-0007](./docs/adr/0007-physical-counter-battery-radar.md) — Physical Counter-Battery Radar and Battery Silenced
- **Specs & Roadmap**:
  - [#20 Spec: Counter-Battery v1 MVP](https://github.com/NullCoderException/counter-battery/issues/20) *(complete)*
  - [#58 Post-v1 Roadmap](https://github.com/NullCoderException/counter-battery/issues/58) — v2 core loop (Battery Command Pips, the Radar Truck, Radar Masking and Howitzer Chaff rounds are in; next are Local Hotseat 2P and more).
  - [DESIGN.md](./DESIGN.md) is kept for historical context and superseded by the docs above.
