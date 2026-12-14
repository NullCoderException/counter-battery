/**
 * Public Simulation Seam (`src/sim/index.ts`) — ADR-0003.
 *
 * External callers outside `src/sim/` must import simulation capabilities
 * exclusively from this entry point, never from internal submodules.
 *
 * Zero Three.js and zero DOM dependencies are permitted anywhere in `src/sim/`.
 */

import type {
  ComputeScootFieldFn,
  CreateMatchFn,
  PreviewAimFn,
  RestoreMatchFn,
  SampleScootPathFn,
  SolveAimForTargetFn,
} from '../contracts/sim';
import { solveAimForTargetImpl } from './aiming';
import { computeAimPreview } from './ballistics';
import { createMatchEngine, restoreMatchEngine } from './engine';

export const createMatch: CreateMatchFn = (config) => createMatchEngine(config);

export const restoreMatch: RestoreMatchFn = (snapshot) => restoreMatchEngine(snapshot);

export const previewAim: PreviewAimFn = (view, unitId, aim) =>
  computeAimPreview(view, unitId, aim);

export const solveAimForTarget: SolveAimForTargetFn = (
  view,
  unitId,
  targetWorldPos,
  elevationDeg,
) => solveAimForTargetImpl(view, unitId, targetWorldPos, elevationDeg);

export const computeScootField: ComputeScootFieldFn = (_view, _unitId) => {
  throw new Error('computeScootField is not yet implemented (see issue #37).');
};

export const sampleScootPath: SampleScootPathFn = (_field, _destination) => {
  throw new Error('sampleScootPath is not yet implemented (see issue #37).');
};
