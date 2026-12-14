/**
 * Public Presentation Seam (`src/render/index.ts`) — ADR-0003.
 *
 * All Three.js objects live behind `DioramaRenderer`; zero `THREE.*` types
 * cross out of this module.
 */

import type { DioramaRenderer } from '../contracts/client';
import { buildDioramaRenderer } from './diorama-renderer';

export function createDioramaRenderer(): DioramaRenderer {
  return buildDioramaRenderer();
}
