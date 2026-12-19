/**
 * Public Audio Seam (`src/audio/index.ts`) — ADR-0004.
 *
 * Fifth client module. It may import only from `src/contracts/`, is driven only by `src/app/`
 * through `PlaybackCue`s and `ClientSettings`, and never imports `sim`, `render`, `ui` or `app`.
 * Because it hears the match only through cues, it inherits their ADR-0001 leak rule: nothing can
 * sound stronger, louder or different because of hidden enemy state.
 *
 * Issue #60 adds the procedural engine: Howitzer discharge, MLRS ignition and impacts.
 * Issue #82 adds the incoming whistle, the intel cues and the interface sounds.
 */

import type { CreateAudioEngineFn } from '../contracts/client';
import { createAudioEngine } from './engine';

export {
  AUDIO_VOICE_CAP,
  createAudioEngine,
  type AudioEngineOptions,
  type ProceduralAudioEngine,
  type VoiceTraceEvent,
} from './engine';
export type { SoundKind } from './sounds';

// Compile-time check that the engine factory still satisfies the contracts port.
const _portCheck: CreateAudioEngineFn = createAudioEngine;
void _portCheck;
