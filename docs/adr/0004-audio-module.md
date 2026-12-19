---
status: accepted
---

# Audio as a Fifth Client Module Driven by Playback Cues

Counter-Battery adds `src/audio/` as a fifth top-level module next to `src/sim/`, `src/render/`, `src/ui/` and `src/app/` (ADR-0003). It implements the `AudioEngine` port from `src/contracts/client.ts`, may import only from `src/contracts/`, and is driven only by `src/app/`, which forwards every `PlaybackCue` it receives from the renderer's `onCue` and the current `ClientSettings` (mute, volume). `src/audio/` never imports `sim`, `render`, `ui` or `app`, and neither `render` nor `ui` imports it.

The playback cue set grows to cover what audio and effects need: one `projectile_launched` per friendly projectile, one `projectile_visible` per terminal-masked incoming projectile at its `visibleFromTimeSec`, `projectile_impacted` with ordnance type and position, the existing Origin Zone and Impact Contact cues, and `unit_scoot_started` / `unit_scoot_ended` for the viewer's own Units.

## Considered Options

- **Audio inside `src/render/`**: the renderer already owns the playback clock, but it would tie Web Audio to Three.js code, make sound untestable without a WebGL scene, and give audio direct access to renderer state that cues deliberately leave out.
- **Audio inside `src/app/`**: avoids a new directory, but the coordinator is meant to stay thin and would then own synthesis, mixing and an `AudioContext` lifecycle.
- **Audio reading the `ResolutionTimeline` itself**: gives audio precise scheduling, but duplicates the playback clock (skip, fast-forward, cinematic hold) and creates a second place where masking rules have to be re-applied correctly.

## Consequences

- **One leak rule for sound and effects (ADR-0001)**: cues are derived only from the player-projected `ResolutionTimeline`. No cue exists for a hidden enemy launch, Scoot or position, and no payload carries more than the player's view already shows. Because audio hears the match only through cues, nothing can be stronger, louder or different because a hidden enemy was hit, launched or moved.
- **Timing follows the picture**: sounds trigger at the renderer's visual milestones, so skipping the cinematic or fast-forwarding playback keeps sound and picture together. When playback is fast-forwarded, the remaining cues arrive in one frame and the audio engine must tolerate that burst.
- **Guardrail**: the import-seam check gains an `audio` zone (`audio-dag`, `audio-no-three`) and lets `src/app/` import the `src/audio` entry point. No existing rule is loosened; `render` and `ui` importing `src/audio` is already rejected by their `*-dag` rules.
- **Settings ownership**: `src/app/` owns the persisted settings store and pushes `ClientSettings` to the audio engine, the renderer and the HUD. `src/audio/` never touches `localStorage`.
- **Camera distance on impacts (issue #60)**: `projectile_impacted` carries an optional `cameraDistanceMeters`, stamped by the renderer when the cue fires, so impact loudness can fall off with distance from the player's own camera. It describes the viewer's viewpoint only and is the same for friendly and enemy impacts, so it adds nothing to what the picture already shows.
- **Visible window on the incoming cue (issue #82)**: `projectile_visible` carries an optional `visibleWindowSec`, the masked launch's `impactTimeSec - visibleFromTimeSec`, so the incoming whistle fills exactly the window the player sees and ends on the impact. Both ends are already in the player-projected timeline. The whistle's pitch and length come from that window and the ordnance type only, never from the hidden part of the flight.
- **Interface sounds outside the cue stream (issue #82)**: the `AudioEngine` port gains an optional `playInterfaceSound` for unit select, Aim/Scoot mode toggle and fire confirm. `src/app/` calls it only for an accepted action of the player, so it describes the player's own input and nothing else. A friendly Scoot is heard through `unit_scoot_started`, which exists for the viewer's own Units only, so an AI Scoot stays silent.
- **Empty at first**: issue #77 lands the seam with a silent engine. Sounds arrive in #60 and #82; the contract additions they needed are the three bullets above.
