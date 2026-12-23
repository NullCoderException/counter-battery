import { defineConfig, devices } from '@playwright/test';

// Headless-Chromium WebGL smoke tests (#54). Kept separate from the Vitest suite:
// run with `npm run test:e2e`. SwiftShader renders the diorama at ~130 ms/frame,
// so timeouts are generous and the specs avoid screenshots. The multi-turn playtest (#121) is
// its own project, run with `npm run test:e2e:playtest`, so the CI smoke test stays quick.
const PORT = 5174;
const BASE_URL = `http://127.0.0.1:${PORT}`;

const PLAYTEST_SPEC = '**/playtest.spec.ts';

// Optional override for environments with a preinstalled Chromium whose build differs
// from the one this @playwright/test version expects. CI leaves it unset and uses the
// browser installed by `npx playwright install --with-deps chromium`.
const executablePath = process.env.PW_CHROMIUM_PATH || undefined;

const chromiumSwiftShader = {
  ...devices['Desktop Chrome'],
  viewport: { width: 1280, height: 800 },
  launchOptions: {
    ...(executablePath ? { executablePath } : {}),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  },
};

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 30_000 },
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {
    baseURL: BASE_URL,
    trace: 'off',
    screenshot: 'off',
    video: 'off',
    actionTimeout: 30_000,
    navigationTimeout: 60_000,
    viewport: { width: 1280, height: 800 },
  },
  projects: [
    { name: 'smoke', testIgnore: PLAYTEST_SPEC, use: chromiumSwiftShader },
    { name: 'playtest', testMatch: PLAYTEST_SPEC, timeout: 900_000, use: chromiumSwiftShader },
  ],
  webServer: {
    // `vite build` (without the typecheck) takes well under a second, so always serve a
    // fresh production bundle instead of trusting a possibly stale `dist/`.
    command: `npx vite build && npx vite preview --port ${PORT} --strictPort --host 127.0.0.1`,
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
