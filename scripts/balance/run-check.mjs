// Launcher for `npm run balance:check`. Unlike `run.mjs` it bundles the harness first: the same
// matches play about a quarter faster than through Vite's module runner, and threads can load it.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = await mkdtemp(path.join(tmpdir(), 'balance-check-'));

try {
  await build({
    root: here,
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    build: {
      ssr: true,
      outDir,
      emptyOutDir: false,
      minify: false,
      rollupOptions: {
        input: [path.join(here, 'check.ts'), path.join(here, 'check-worker.ts')],
        output: { entryFileNames: '[name].mjs', chunkFileNames: '[name].mjs' },
      },
    },
  });
  const { main } = await import(pathToFileURL(path.join(outDir, 'check.mjs')).href);
  const passed = await main(process.argv.slice(2), path.join(outDir, 'check-worker.mjs'));
  process.exitCode = passed ? 0 : 1;
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 2;
} finally {
  await rm(outDir, { recursive: true, force: true });
}
