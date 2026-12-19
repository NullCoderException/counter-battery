/**
 * Public Audio Seam (`src/audio/index.ts`) — ADR-0004.
 *
 * Fifth client module. It may import only from `src/contracts/`, is driven only by `src/app/`
 * through `PlaybackCue`s and `ClientSettings`, and never imports `sim`, `render`, `ui` or `app`.
 * Because it hears the match only through cues, it inherits their ADR-0001 leak rule: nothing can
 * sound stronger, louder or different because of hidden enemy state.
 *
 * Issue #77 creates the seam only. This engine is silent; the procedural sounds arrive in #60.
 */

import type { AudioEngine, CreateAudioEngineFn } from '../contracts/client';

export const createAudioEngine: CreateAudioEngineFn = (): AudioEngine => ({
  handleCue(): void {},
  applySettings(): void {},
  dispose(): void {},
});
