import { defineConfig } from '@playwright/test';

const port = 5191;
export default defineConfig({
  testDir: '.',
  testMatch: /baseline\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  timeout: 420000,
  outputDir: './test-results',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    channel: 'chrome',
    viewport: { width: 1440, height: 960 },
    trace: 'off',
  },
  webServer: {
    command: `npm run dev:web -- --port ${port} --strictPort`,
    cwd: '/Users/lau/workspace/berserk/apps/axon',
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: true,
    timeout: 120000,
  },
});
