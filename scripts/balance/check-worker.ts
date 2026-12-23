/** One thread of `npm run balance:check`: plays the slices it is sent until it is terminated. */

import { parentPort } from 'node:worker_threads';
import { playSlice, type Slice } from './cells';
import type { RulesetOverrides } from './rulesets';

export interface SliceRequest {
  readonly slice: Slice;
  readonly overrides: RulesetOverrides;
}

parentPort!.on('message', ({ slice, overrides }: SliceRequest) => {
  parentPort!.postMessage(playSlice(slice, overrides));
});
