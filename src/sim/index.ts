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
  DiagnoseAiHoldFireFn,
  PreviewAimFn,
  RestoreMatchFn,
  SampleScootPathFn,
  SolveAimForTargetFn,
} from '../contracts/sim';
import { diagnoseAiHoldFire as diagnoseAiHoldFireImpl } from './ai-commander';
import { solveAimForTargetImpl } from './aiming';
import { computeAimPreview } from './ballistics';
import { createMatchEngine, restoreMatchEngine } from './engine';
import { computeScootFieldImpl, sampleScootPathImpl } from './scoot';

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

export const computeScootField: ComputeScootFieldFn = (view, unitId) =>
  computeScootFieldImpl(view, unitId);

export const sampleScootPath: SampleScootPathFn = (field, destination) =>
  sampleScootPathImpl(field, destination);

/** Balance-harness diagnostic only: never call it from the player client (ADR-0001). */
export const diagnoseAiHoldFire: DiagnoseAiHoldFireFn = (aiView) =>
  diagnoseAiHoldFireImpl(aiView);
