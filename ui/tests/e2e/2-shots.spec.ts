// Screenshots of every page for design review (T6.8), written to ui/.shots/ (git-ignored):
// `SHOTS=1 npx playwright test` (after 1-ui.spec.ts); skipped otherwise. The project site's
// pictures are not taken here: they come from the made-up demo networks (tests/demo/run.sh).
// Expects the state left by ui.spec.ts (admin `admin`, some traffic).
import { test } from '@playwright/test';
import { resolve } from 'node:path';
import { failOnPageErrors } from './page-errors';

// REQ: API-005 — a page error fails the test, as in 1-ui.spec.ts.
failOnPageErrors(test);

const review = (name: string) => resolve(import.meta.dirname, '../../.shots', `${name}.jpg`);

test.skip(!process.env.SHOTS, 'set SHOTS=1 to capture screenshots');

for (const theme of ['light', 'dark'] as const) {
  test(`screenshots (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    await page.setViewportSize({ width: 1280, height: 860 });
    // Every e2e query comes from 127.0.0.1, which reads as masked client IPs (OPS-003); keep
    // that banner out of the pictures.
    await page.route('**/api/v1/system/info', async (route) => {
      const res = await route.fetch();
      const info = await res.json();
      delete info.clientIpsMasked;
      await route.fulfill({ response: res, json: info });
    });
    await page.goto('/');
    await page.getByLabel('Username', { exact: true }).fill('admin');
    await page.getByLabel('Password', { exact: true }).fill('correct horse battery');
    await page.getByRole('button', { name: 'Sign in' }).click();
    for (const [name, path] of [
      ['dashboard-full', '/#/'],
      ['lists', '/#/lists'],
      ['settings', '/#/settings?tab=tokens'],
      ['cache', '/#/cache'],
      ['explain', '/#/explain?name=ads.e2e.test&client=127.0.0.1'],
      ['analyze', '/#/analyze?q=' + encodeURIComponent('from -1h | by name, status | stats count, p95(latency)')],
      ['anomalies', '/#/anomalies'],
      ['clients', '/#/clients'],
      ['groups', '/#/groups'],
      ['upstreams', '/#/upstreams'],
      ['local-dns', '/#/local-dns'],
      ['alerts', '/#/alerts'],
      ['cluster', '/#/cluster'],
      ['clients-discovered', '/#/clients?tab=discovered'],
      ['settings-system', '/#/settings?tab=system'],
      ['settings-queries', '/#/settings?tab=queries'],
    ]) {
      await page.goto(path);
      await page.waitForTimeout(600);
      await page.screenshot({ path: review(`${name}-${theme}`), type: 'jpeg', quality: 80, fullPage: true });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#/');
    await page.waitForTimeout(600);
    await page.screenshot({ path: review(`phone-dashboard-${theme}`), type: 'jpeg', quality: 80 });
  });
}
