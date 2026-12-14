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

export const createMatch: CreateMatchFn = (_config) => {
  throw new Error('MatchEngine.createMatch is not yet implemented (see issue #32).');
};

export const restoreMatch: RestoreMatchFn = (_snapshot) => {
  throw new Error('MatchEngine.restoreMatch is not yet implemented (see issue #32).');
};

export const previewAim: PreviewAimFn = (_view, _unitId, _aim) => {
  throw new Error('previewAim is not yet implemented (see issue #32).');
};

export const solveAimForTarget: SolveAimForTargetFn = (_view, _unitId, _targetWorldPos, _elevationDeg) => {
  throw new Error('solveAimForTarget is not yet implemented (see issue #34).');
};

export const computeScootField: ComputeScootFieldFn = (_view, _unitId) => {
  throw new Error('computeScootField is not yet implemented (see issue #37).');
};

export const sampleScootPath: SampleScootPathFn = (_field, _destination) => {
  throw new Error('sampleScootPath is not yet implemented (see issue #37).');
};
