# Counter-Battery (Working Title) — Initial Design Doc

> **Status:** Historical Draft (Superseded) — Do not use this document as an implementation reference. It has been superseded by [Issue #20 (Spec: Counter-Battery v1 MVP)](https://github.com/NullCoderException/counter-battery/issues/20), [`GLOSSARY.md`](./GLOSSARY.md), and the accepted ADRs in [`docs/adr/`](./docs/adr/). Note in particular that v1 uses `src/contracts/` (not `src/sim/types.ts`), Player vs. AI only, manual counter-battery radar, and cuts `Recon / Decoy` from v1 scope.

## 1. Elevator Pitch
A 3D turn-based modern artillery duel built with **Three.js**. It takes the timeless satisfaction of classic artillery games (angle, power, wind, destructible terrain) and adds a modern tactical twist: **MLRS salvos, counter-battery radar, and shoot-and-scoot positioning**. Firing big weapons wins ground, but every shot lights you up on enemy radar—forcing a constant gamble between firepower and staying hidden.

---

## 2. Learning Goals
This project has two equal goals:
1. **Game Development:** Learn Three.js (3D terrain, lighting, camera work, particle trails/VFX), deterministic ballistic physics, turn-based state machines, simple AI opponents, and game feel ("juice").
2. **Antigravity & AI Workflows:** Practice combining custom skills (e.g., Matt Pocock's `grilling`, `codebase-design`, `tdd`, `code-review`) with Antigravity orchestration (`/plan`, `/teamwork`, `/swarm`, `/browser` visual testing) on a real codebase.

---

## 3. Core Gameplay Loop (Draft)
Each turn, a player (or AI commander) operates a small battery (1–2 units for v1) on a 3D valley/ridge battlefield:

1. **Assess & Recon:** Check wind vector, terrain elevation, and last known enemy radar pings.
2. **Action Phase (AP / Turn Budget):**
   - **Move (Scoot):** Reposition along traversable terrain before or after firing.
   - **Aim & Fire (Shoot):** Choose weapon, azimuth (horizontal angle), elevation (vertical angle), and power/charge.
3. **Resolution & Ballistics:**
   - Camera tracks the shell or MLRS rocket salvo across the 3D terrain.
   - Impacts deform the terrain heightmap, spawn craters/smoke, and apply splash damage.
4. **Counter-Battery Radar:**
   - Firing generates a **Radar Signature** proportional to weapon loudness/volume.
   - Enemy counter-battery radar calculates an approximate origin zone (smaller & more accurate for loud salvos like MLRS).
   - If the opponent has an armed counter-battery reaction (or on their next turn), they can drop fire onto that grid—rewarding players who shoot-and-scoot.

---

## 4. Weapons & Modern Mechanics (v1 Scope)
Keep v1 focused on 3 distinct, high-contrast options:

| Weapon / Tool | Role | Radar Signature | Notes |
| :--- | :--- | :--- | :--- |
| **155mm Howitzer** | Precision single shell | Low–Medium | High direct damage, clean ballistic arc, reliable workhorse. |
| **MLRS Salvo** | Area saturation (6–8 rockets) | Very High | Ripple-fired with spread; melts cover and punishes stationary targets, but guarantees a tight counter-battery lock. |
| **Recon / Decoy** *(TBD)* | Utility | Low / Fake | Either reveals a region or spoofs a false firing signature to bait counter-battery fire. |

---

## 5. Visual Style & Tech Stack
- **Engine / Renderer:** `Three.js` (Vite + TypeScript)
- **Visual Direction:** Stylized low-poly / tabletop tactical diorama (crisp lighting, readable height contours, dramatic glowing trajectories, chunky smoke plumes and craters). Keeps asset creation lightweight while looking genuinely great in 3D.
- **Testing:** `Vitest` for pure simulation logic.
- **Architecture Principle (Simulation vs. Presentation):**
  - `src/sim/` — Pure TypeScript (zero Three.js imports): heightmap math, ballistics, wind, damage, radar signature calculation, turn state machine, AI. Easy to unit test with TDD and safe for parallel agents to build.
  - `src/render/` — Three.js scene, terrain mesh updates, unit models, trajectory preview, follow-cam, particle VFX.
  - `src/ui/` — Minimal HUD (azimuth/elevation/power controls, wind indicator, weapon selector, turn/radar status).

---

## 6. Phased Roadmap

### Phase 0: Design & Foundation
- Refine this design doc (lock camera controls, exact counter-battery rules, and v1 scope).
- Scaffold Vite + TypeScript + Three.js + Vitest repo.
- Establish shared types/interfaces (`src/sim/types.ts`) so modules can be developed cleanly in parallel.

### Phase 1: Playable Vertical Slice (v1 MVP)
- Procedural 3D heightmap terrain with crater deformation.
- Ballistic physics with gravity + wind.
- Turn loop: Move + Aim + Fire (Howitzer & MLRS).
- Counter-battery radar ping visualization (uncertainty circle/cone on the battlefield).
- Basic AI opponent (or local hotseat 2P — TBD).

### Phase 2: Game Feel & Polish
- Dynamic ballistic follow-cam + smooth camera transitions.
- Rocket trails, muzzle flash, crater smoke, procedural Web Audio SFX.
- Polish HUD & aiming aids (ghost arc preview for initial trajectory).

### Phase 3: Post-v1 Expansion (Tech Tree & Upgrades)
Built on top of the solid v1 engine:
- **Between-match / multi-round progression** with a lightweight tech tree:
  - *Ordnance:* Extended-range rocket-assisted projectiles, airburst shells, larger MLRS pods.
  - *Mobility:* Faster shoot-and-scoot engines, steeper hill climbing.
  - *Electronic Warfare:* Radar jamming, decoys, faster counter-battery lock-on.
- Multiple biomes / weather conditions (gusting wind, night battle with tracer lighting).

---

## 7. Open Questions to Refine Next
1. **Player Mode for v1:** Player vs. AI first, Hotseat 2P first, or both?
2. **Counter-Battery Timing:** Should counter-battery fire be an *automated reaction* (enemy battery auto-fires at your old spot if they saved an Overwatch/CB charge) or *manual* (you just get a glowing radar circle on your next turn to aim at)?
3. **Fog of War:** Are enemy units completely hidden until spotted/pinged by radar, or always visible on the 3D map?
4. **Unit Count:** 1 versatile vehicle per side (switches between gun/rockets) or a 2-unit battery (1 Howitzer + 1 MLRS)?
5. **Aiming Controls:** Classic numeric/slider inputs (Azimuth / Elevation / Power) or 3D mouse-drag aiming on the battlefield, or both?
