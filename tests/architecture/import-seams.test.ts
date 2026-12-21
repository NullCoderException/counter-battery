import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  analyzeSourceFile,
  analyzeWorkspaceSeamViolations,
  type SeamViolationRule,
} from './seam-analyzer';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function expectViolation(
  filePath: string,
  content: string,
  expectedRule: SeamViolationRule,
): void {
  const violations = analyzeSourceFile({ path: filePath, content });
  expect(violations.length).toBeGreaterThan(0);
  expect(violations.map((v) => v.rule)).toContain(expectedRule);
}

describe('ADR-0003 module-seam guardrail (workspace)', () => {
  it('reports zero import-seam violations across the repository', () => {
    const violations = analyzeWorkspaceSeamViolations(REPO_ROOT);
    expect(violations).toEqual([]);
  });
});

describe('ADR-0003 module-seam guardrail (intentional violation detection)', () => {
  it('rejects any import inside src/contracts/sim.ts', () => {
    expectViolation(
      'src/contracts/sim.ts',
      `import type { Vec2 } from './other';\nexport type X = Vec2;`,
      'contracts-sim-zero-imports',
    );
    expectViolation(
      'src/contracts/sim.ts',
      `export * from 'three';`,
      'contracts-sim-zero-imports',
    );
  });

  it('rejects Three.js or non-sim-contract imports in src/contracts/client.ts', () => {
    expectViolation(
      'src/contracts/client.ts',
      `import type * as THREE from 'three';\nexport interface Bad { obj: THREE.Object3D; }`,
      'contracts-no-three',
    );
    expectViolation(
      'src/contracts/client.ts',
      `import { createDioramaRenderer } from '../render';\nexport const x = createDioramaRenderer;`,
      'contracts-client-only-sim-contracts',
    );
    expectViolation(
      'src/contracts/client.ts',
      `export interface Leaky { cam: THREE.PerspectiveCamera; }`,
      'contracts-no-three',
    );
    expectViolation(
      'src/contracts/client.ts',
      `export type LeakyImportType = import('three').Scene;`,
      'contracts-no-three',
    );
  });

  it('allows src/contracts/client.ts to import only src/contracts/sim.ts', () => {
    const violations = analyzeSourceFile({
      path: 'src/contracts/client.ts',
      content: `import type { FactionView } from './sim';\nexport type Snapshot = FactionView;`,
    });
    expect(violations).toEqual([]);
  });

  it('rejects Three.js, DOM, and non-sim imports inside src/sim/', () => {
    expectViolation(
      'src/sim/ballistics.ts',
      `import * as THREE from 'three';\nexport const v = new THREE.Vector3();`,
      'sim-no-three',
    );
    expectViolation(
      'src/sim/ballistics.ts',
      `export async function load() { return import('three/examples/jsm/Addons.js'); }`,
      'sim-no-three',
    );
    expectViolation(
      'src/sim/engine.ts',
      `export function readDom(el: HTMLElement) { return document.body.contains(el); }`,
      'sim-no-dom',
    );
    expectViolation(
      'src/sim/engine.ts',
      `export const width = window.innerWidth;`,
      'sim-no-dom',
    );
    expectViolation(
      'src/sim/engine.ts',
      `export const doc = globalThis.document;`,
      'sim-no-dom',
    );
    expectViolation(
      'src/sim/engine.ts',
      `/// <reference lib="dom" />\nexport const x = 1;`,
      'sim-no-dom',
    );
    expectViolation(
      'src/sim/engine.ts',
      `import type { HudState } from '../contracts/client';\nexport type H = HudState;`,
      'sim-dag',
    );
  });

  it('allows src/sim/ internal imports and src/contracts/sim.ts imports', () => {
    const violations = analyzeSourceFile({
      path: 'src/sim/engine.ts',
      content: [
        `import type { FactionView, Vec3 } from '../contracts/sim';`,
        `import { stepBallistics } from './ballistics';`,
        `export function run(v: FactionView, p: Vec3) { return stepBallistics(v, p); }`,
      ].join('\n'),
    });
    expect(violations).toEqual([]);
  });

  it('rejects Three.js, render, and sim imports inside src/ui/', () => {
    expectViolation(
      'src/ui/hud.ts',
      `import * as THREE from 'three';\nexport const x = THREE.MathUtils.degToRad(10);`,
      'ui-no-three',
    );
    expectViolation(
      'src/ui/hud.ts',
      `import { createDioramaRenderer } from '../render';\nexport const r = createDioramaRenderer;`,
      'ui-no-render',
    );
    expectViolation(
      'src/ui/hud.ts',
      `import { createMatch } from '../sim';\nexport const m = createMatch;`,
      'ui-no-sim',
    );
    expectViolation(
      'src/ui/hud.ts',
      `import { traceArc } from '../sim/ballistics';\nexport const t = traceArc;`,
      'sim-public-entrypoint-only',
    );
  });

  it('rejects UI and simulation imports inside src/render/', () => {
    expectViolation(
      'src/render/diorama.ts',
      `import { mountHud } from '../ui';\nexport const h = mountHud;`,
      'render-no-ui',
    );
    expectViolation(
      'src/render/diorama.ts',
      `import { createMatch } from '../sim';\nexport const m = createMatch;`,
      'render-no-sim',
    );
    expectViolation(
      'src/render/diorama.ts',
      `import { sampleHeight } from '../sim/terrain';\nexport const s = sampleHeight;`,
      'sim-public-entrypoint-only',
    );
  });

  it('rejects deep simulation imports and direct Three.js imports in src/app/, tests/, and scripts/', () => {
    expectViolation(
      'src/app/coordinator.ts',
      `import { traceArc } from '../sim/ballistics';\nexport const t = traceArc;`,
      'sim-public-entrypoint-only',
    );
    expectViolation(
      'src/app/coordinator.ts',
      `import * as THREE from 'three';\nexport const s = new THREE.Scene();`,
      'app-no-three',
    );
    expectViolation(
      'tests/sim/ballistics.test.ts',
      `import { traceArc } from '../../src/sim/ballistics';\nexport const t = traceArc;`,
      'sim-public-entrypoint-only',
    );
    expectViolation(
      'scripts/balance/harness.ts',
      `import { planAiTurnFromView } from '../../src/sim/ai-commander';\nexport const p = planAiTurnFromView;`,
      'sim-public-entrypoint-only',
    );
  });

  it('ADR-0004: restricts src/audio/ to src/contracts/* and keeps it away from every other module', () => {
    expectViolation(
      'src/audio/engine.ts',
      `import { createMatch } from '../sim';\nexport const m = createMatch;`,
      'audio-dag',
    );
    expectViolation(
      'src/audio/engine.ts',
      `import { sampleHeight } from '../sim/terrain';\nexport const s = sampleHeight;`,
      'sim-public-entrypoint-only',
    );
    expectViolation(
      'src/audio/engine.ts',
      `import { createDioramaRenderer } from '../render';\nexport const r = createDioramaRenderer;`,
      'audio-dag',
    );
    expectViolation(
      'src/audio/engine.ts',
      `import { mountHud } from '../ui';\nexport const h = mountHud;`,
      'audio-dag',
    );
    expectViolation(
      'src/audio/engine.ts',
      `import { bootstrapApp } from '../app';\nexport const b = bootstrapApp;`,
      'audio-dag',
    );
    expectViolation(
      'src/audio/engine.ts',
      `import * as THREE from 'three';\nexport const l = new THREE.AudioListener();`,
      'audio-no-three',
    );

    // Only src/app/ may drive audio: render, ui and sim must not import it.
    expectViolation(
      'src/render/diorama.ts',
      `import { createAudioEngine } from '../audio';\nexport const a = createAudioEngine;`,
      'render-dag',
    );
    expectViolation(
      'src/ui/hud.ts',
      `import { createAudioEngine } from '../audio';\nexport const a = createAudioEngine;`,
      'ui-dag',
    );
    expectViolation(
      'src/sim/engine.ts',
      `import { createAudioEngine } from '../audio';\nexport const a = createAudioEngine;`,
      'sim-dag',
    );
    // src/app/ uses the public entry point, never audio internals.
    expectViolation(
      'src/app/coordinator.ts',
      `import { synth } from '../audio/synth';\nexport const s = synth;`,
      'app-dag',
    );

    const allowed = [
      {
        path: 'src/audio/engine.ts',
        content: [
          `import type { AudioEngine, PlaybackCue } from '../contracts/client';`,
          `import type { Vec3 } from '../contracts/sim';`,
          `import { mix } from './mixer';`,
          `export type T = AudioEngine | PlaybackCue | Vec3;`,
          `export const m = mix;`,
        ].join('\n'),
      },
      {
        path: 'src/app/coordinator.ts',
        content: `import { createAudioEngine } from '../audio';\nexport const a = createAudioEngine;`,
      },
    ];
    for (const file of allowed) {
      expect(analyzeSourceFile(file)).toEqual([]);
    }
  });

  it('allows src/app/ and tests/ to consume simulation through src/sim public entry point', () => {
    const appViolations = analyzeSourceFile({
      path: 'src/app/coordinator.ts',
      content: [
        `import type { HudState } from '../contracts/client';`,
        `import { DEFAULT_DIFFICULTY_PRESET } from '../contracts/sim';`,
        `import { createMatch } from '../sim';`,
        `import { createDioramaRenderer } from '../render';`,
        `import { mountHud } from '../ui';`,
        `export { createMatch, createDioramaRenderer, mountHud, DEFAULT_DIFFICULTY_PRESET };`,
        `export type H = HudState;`,
      ].join('\n'),
    });
    expect(appViolations).toEqual([]);

    const testViolations = analyzeSourceFile({
      path: 'tests/sim/engine.test.ts',
      content: `import { createMatch } from '../../src/sim';\nexport const m = createMatch;`,
    });
    expect(testViolations).toEqual([]);
  });

  it('ADR-0005: blocks src/sim/ai-commander.ts from importing engine.ts, snapshot.ts, or history.ts', () => {
    expectViolation(
      'src/sim/ai-commander.ts',
      `import { createMatchEngine } from './engine';\nexport const e = createMatchEngine;`,
      'ai-commander-isolation',
    );
    expectViolation(
      'src/sim/ai-commander.ts',
      `import type { InternalMatchState } from './snapshot';\nexport type S = InternalMatchState;`,
      'ai-commander-isolation',
    );
    expectViolation(
      'src/sim/ai-commander.ts',
      `import { revealHistory } from './history';\nexport const h = revealHistory;`,
      'ai-commander-isolation',
    );

    const allowed = analyzeSourceFile({
      path: 'src/sim/ai-commander.ts',
      content: [
        `import type { MatchEngine } from '../contracts/sim';`,
        `import { createPrng } from './prng';`,
        `import { computeScootFieldImpl } from './scoot';`,
        `export type E = MatchEngine;`,
        `export { createPrng, computeScootFieldImpl };`,
      ].join('\n'),
    });
    expect(allowed).toEqual([]);
  });
});
