import { defineConfig } from '@playwright/test';

// The screenshot demo (run.sh) only: run.sh starts the servers, so there is no webServer here.
export default defineConfig({
  testDir: '.',
  workers: 1,
  reporter: 'list',
  timeout: 90_000,
  expect: { timeout: 15_000 },
});
