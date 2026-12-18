// Launcher for `npm run balance`: loads the TypeScript harness through Vite's module
// runner (no extra dev dependency) and forwards CLI arguments.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const { module } = await runnerImport(path.join(here, 'main.ts'), {
  configFile: false,
  logLevel: 'silent',
});

try {
  module.main(process.argv.slice(2));
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
