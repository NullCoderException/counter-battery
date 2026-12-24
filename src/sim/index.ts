/**
 * Public Simulation Seam (`src/sim/index.ts`) — ADR-0003, ADR-0005.
 *
 * External callers outside `src/sim/` must import simulation capabilities
 * exclusively from this entry point, never from internal submodules.
 *
 * Zero Three.js and zero DOM dependencies are permitted anywhere in `src/sim/`.
 */

import type {
  ComputeScootFieldFn,
  CreateAiCommanderFn,
  CreateMatchFn,
  DiagnoseAiHoldFireFn,
  PreviewAimFn,
  ReadRadarMaskingFn,
  RestoreAiCommanderFn,
  RestoreMatchFn,
  SampleScootPathFn,
  SolveAimForTargetFn,
} from '../contracts/sim';
import {
  createAiCommanderImpl,
  diagnoseAiHoldFire as diagnoseAiHoldFireImpl,
  restoreAiCommanderImpl,
} from './ai-commander';
import { solveAimForTargetImpl } from './aiming';
import { computeAimPreview } from './ballistics';
import { createMatchEngine, restoreMatchEngine } from './engine';
import { readRadarMaskingImpl } from './radar-masking';
import { computeScootFieldImpl, sampleScootPathImpl } from './scoot';

export const createMatch: CreateMatchFn = (config) => createMatchEngine(config);

export const restoreMatch: RestoreMatchFn = (snapshot) => restoreMatchEngine(snapshot);

export const createAiCommander: CreateAiCommanderFn = (config) => createAiCommanderImpl(config);

export const restoreAiCommander: RestoreAiCommanderFn = (snapshot) =>
  restoreAiCommanderImpl(snapshot);

export const previewAim: PreviewAimFn = (view, unitId, aim, ordnanceType) =>
  computeAimPreview(view, unitId, aim, ordnanceType);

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

export const readRadarMasking: ReadRadarMaskingFn = (view, unitId, at) =>
  readRadarMaskingImpl(view, unitId, at);

/** Balance-harness diagnostic only: never call it from the player client (ADR-0001). */
export const diagnoseAiHoldFire: DiagnoseAiHoldFireFn = (aiView, difficulty, turn) =>
  diagnoseAiHoldFireImpl(aiView, difficulty, turn);
