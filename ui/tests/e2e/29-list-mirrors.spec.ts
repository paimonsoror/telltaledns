// REQ: FLT-020 (ADR-337) — the Lists page says whether a list with mirrors is on its primary address or a mirror, and since
// when and why when that isn't its own address; a list without mirrors says nothing. A list with mirrors opens their
// addresses under its row: closed at first, in the order they are tried, with where they come from and which one gave the
// copy in use, for everyone who sees the page and without widening the table. The form's Mirrors field keeps "use the
// built-in ones" and "none" apart. The server's lists are inline rules (no internet): where a copy came from, and the
// mirrors, are mocked.
// Expects the state 1-ui.spec.ts leaves (the admin), as 5-each-keys.spec.ts does.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { failOnPageErrors, listen } from './page-errors';

failOnPageErrors(test);

const ADMIN = { user: 'admin', pass: 'correct horse battery' };
const VIEWER = { user: 'mirror-viewer', pass: 'a viewer password for mirrors' };
const GITLAB = 'https://gitlab.com/hagezi/mirror/-/raw/main/dns-blocklists/adblock/pro.txt';
const CODEBERG = 'https://codeberg.org/hagezi/mirror2/raw/branch/main/dns-blocklists/adblock/pro.txt';
const OWN = 'https://mirror.example.net/lists/a-rather-long-folder-name/another-one/ads-and-trackers.txt';

async function signIn(page: Page, who = ADMIN) {
  await page.goto('/');
  await page.getByLabel('Username', { exact: true }).fill(who.user);
  await page.getByLabel('Password', { exact: true }).fill(who.pass);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' }).first()).toBeVisible({ timeout: 30_000 });
}

const table = (page: Page) => page.locator('section.card').filter({ has: page.locator('table') }).first();

test('flt_020 a row says primary or mirror, and why when the list is not on its own address', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  let servedFrom: Record<string, unknown> | undefined = { role: 'mirror', host: 'gitlab.com', fallback: false };
  await page.route('**/api/v1/lists', async (r) => {
    const body = await (await r.fetch()).json();
    const items = body.items.map((l: { name: string }) => (l.name === 'e2e-block' ? { ...l, servedFrom } : l));
    await r.fulfill({ json: { ...body, items } });
  });
  await signIn(page);
  await page.goto('/#/lists');
  const row = table(page).locator('tbody tr').filter({ has: page.locator('strong', { hasText: /^e2e-block$/ }) });
  // Configured on a mirror: it says so, and that is nothing to warn about.
  await expect(row.getByTestId('list-served-from')).toHaveText('Mirror: gitlab.com');
  await expect(row.getByTestId('list-fallback')).toHaveCount(0);
  await expect(page.getByTestId('lists-on-fallback')).toHaveCount(0);
  await expect(table(page).getByTestId('list-served-from')).toHaveCount(1);

  servedFrom = { role: 'mirror', host: 'codeberg.org', fallback: true, sinceUnixSeconds: Math.floor(Date.now() / 1000) - 7200, addressError: 'HTTP 404 Not Found' };
  await page.reload();
  await expect(row.getByTestId('list-served-from')).toHaveText('Mirror: codeberg.org');
  await expect(row.getByTestId('list-fallback')).toContainText('Using codeberg.org instead');
  await expect(row.getByTestId('list-fallback')).toContainText('HTTP 404 Not Found');
  // Two sentences, with a space between them.
  await expect(row.getByTestId('list-fallback')).toContainText(/ago\. Its own address: HTTP 404/);
  await expect(page.getByTestId('lists-on-fallback')).toHaveText('1 list is downloading from another address than its own.');

  // No sideways scroll on a narrow screen.
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  servedFrom = { role: 'primary', host: 'raw.githubusercontent.com', fallback: false };
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.reload();
  await expect(row.getByTestId('list-served-from')).toHaveText('Primary: raw.githubusercontent.com');
  await expect(page.getByTestId('lists-on-fallback')).toHaveCount(0);
});

test('flt_020 the form leaves mirrors out for the built-in ones, and sends an empty list for none', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => localStorage.setItem('telltale.mode.admin', 'advanced'));
  const sent: Record<string, unknown>[] = [];
  await page.route('**/api/v1/lists/e2e-mirrors?dryRun=true', async (r) => {
    sent.push(r.request().postDataJSON() as Record<string, unknown>);
    await r.continue();
  });
  await signIn(page);
  await page.goto('/#/lists');
  await page.getByRole('button', { name: 'Add list' }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('e2e-mirrors');
  const builtIn = page.getByRole('checkbox', { name: 'Use the built-in mirrors, if there are any' });
  await expect(builtIn).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Download from' }).fill('https://lists.example.org/ads.txt');
  await expect(builtIn).toBeChecked();
  const check = page.getByRole('button', { name: 'Check', exact: true });
  // The preview replaces Check until the form is taken back.
  const back = page.getByRole('button', { name: 'Change it' });
  await check.click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).not.toHaveProperty('mirrors');

  await back.click();
  await builtIn.uncheck();
  await check.click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1].mirrors).toEqual([]);

  await back.click();
  await page.getByRole('textbox', { name: 'Mirrors' }).fill('https://mirror.example.net/ads.txt\n');
  await check.click();
  await expect.poll(() => sent.length).toBe(3);
  expect(sent[2].mirrors).toEqual(['https://mirror.example.net/ads.txt']);
});

type Extra = Record<string, Record<string, unknown>>;
/** The server's lists with `extra()` put over the rows it names; the other rows have no mirrors. */
async function mock(page: Page, extra: () => Extra) {
  await page.route('**/api/v1/lists', async (r) => {
    const body = await (await r.fetch()).json();
    const items = body.items.map((l: { name: string }) => ({ ...l, ...extra()[l.name] }));
    await r.fulfill({ json: { ...body, items } });
  });
}

const rowOf = (page: Page, name: string) =>
  table(page).locator('tbody tr').filter({ has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
const mirrorsOf = (page: Page, name: string) => rowOf(page, name).getByTestId('list-mirrors');
const addresses = (page: Page, name: string) => mirrorsOf(page, name).locator('li span.mono');

test('flt_020 the mirrors of a list open under its row, by keyboard too, and stay open across a refresh', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  let extra: Extra = { 'e2e-block': { mirrors: [GITLAB, CODEBERG], mirrorsFrom: 'known' } };
  await mock(page, () => extra);
  await signIn(page);
  await page.goto('/#/lists');
  const details = mirrorsOf(page, 'e2e-block');
  const summary = details.locator('summary');
  await expect(summary).toHaveText('2 mirrors (built-in)');
  await expect(details).not.toHaveAttribute('open');
  await expect(addresses(page, 'e2e-block').first()).toBeHidden();
  // A list without mirrors says nothing.
  await expect(rowOf(page, 'e2e-shadow')).toBeVisible();
  await expect(mirrorsOf(page, 'e2e-shadow')).toHaveCount(0);

  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(details).toHaveAttribute('open');
  await expect(details.locator('p')).toHaveText("Tried in this order when the list's own address fails:");
  await expect(addresses(page, 'e2e-block')).toHaveText([GITLAB, CODEBERG]);
  // No copy from another address: nothing is marked.
  await expect(details.getByTestId('list-mirror-in-use')).toHaveCount(0);

  // The page's next read (here brought forward as coming back to the tab does) changes the rows and leaves it open.
  extra = { 'e2e-block': { mirrors: [OWN], mirrorsFrom: 'configured' }, 'e2e-shadow': { mirrors: [GITLAB, OWN], mirrorsFrom: 'configured' } };
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(summary).toHaveText('1 mirror (from your config)');
  await expect(details).toHaveAttribute('open');
  await expect(addresses(page, 'e2e-block')).toHaveText([OWN]);
  await expect(mirrorsOf(page, 'e2e-shadow').locator('summary')).toHaveText('2 mirrors (from your config)');
  await expect(mirrorsOf(page, 'e2e-shadow')).not.toHaveAttribute('open');
  await summary.focus();
  await page.keyboard.press('Space');
  await expect(details).not.toHaveAttribute('open');

  // The advanced view has it too.
  await page.evaluate(() => localStorage.setItem('telltale.mode.admin', 'advanced'));
  await page.reload();
  await expect(rowOf(page, 'e2e-block').locator('.src')).toBeVisible();
  await expect(summary).toHaveText('1 mirror (from your config)');
});

test('flt_020 the mirror that gave the copy in use is marked, and no other', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const from = (host: string, fallback: boolean, mirrorIndex?: number) => ({ role: 'mirror', host, fallback, mirrorIndex });
  let row: Record<string, unknown> = {};
  await mock(page, () => ({ 'e2e-block': { mirrors: [GITLAB, CODEBERG], mirrorsFrom: 'known', ...row } }));
  await signIn(page);
  const details = mirrorsOf(page, 'e2e-block');
  const open = async () => {
    await page.goto('/#/lists');
    await page.reload();
    await details.locator('summary').click();
    await expect(details).toHaveAttribute('open');
  };
  const marked = details.locator('li').filter({ has: page.getByTestId('list-mirror-in-use') });

  row = { servedFrom: from('codeberg.org', true, 1) };
  await open();
  await expect(marked).toHaveCount(1);
  await expect(marked).toHaveText(`${CODEBERG} in use`);

  // From the list's own address, also when that is a mirror on the same host as one listed: nothing.
  row = { servedFrom: from('gitlab.com', false) };
  await open();
  await expect(marked).toHaveCount(0);

  // Two mirrors on one host: the API says which by its place.
  row = { mirrors: [OWN.replace('ads-and', 'ads-or'), OWN, CODEBERG], mirrorsFrom: 'configured', servedFrom: from('mirror.example.net', true, 1) };
  await open();
  await expect(addresses(page, 'e2e-block')).toHaveCount(3);
  await expect(marked).toHaveCount(1);
  await expect(marked).toHaveText(`${OWN} in use`);

  // A node on an earlier version names the host only: nothing is marked, rather than a guess.
  row = { servedFrom: from('codeberg.org', true) };
  await open();
  await expect(marked).toHaveCount(0);

  // A list that is off has no copy in use: no mirror is marked, and the row says neither which address nor a fallback.
  row = { enabled: false, servedFrom: { ...from('codeberg.org', true, 1), addressError: 'HTTP 503 Service Unavailable' } };
  await open();
  await expect(addresses(page, 'e2e-block')).toHaveCount(2);
  await expect(marked).toHaveCount(0);
  await expect(rowOf(page, 'e2e-block').getByTestId('list-served-from')).toHaveCount(0);
  await expect(rowOf(page, 'e2e-block').getByTestId('list-fallback')).toHaveCount(0);
  await expect(rowOf(page, 'e2e-block')).not.toContainText('HTTP 503');

  // A copy from the list's own address says nothing of another address's error (an earlier primary can still send one).
  row = { servedFrom: { ...from('gitlab.com', false), addressError: 'HTTP 503 Service Unavailable' } };
  await open();
  await expect(rowOf(page, 'e2e-block').getByTestId('list-served-from')).toHaveText('Mirror: gitlab.com');
  await expect(rowOf(page, 'e2e-block')).not.toContainText('HTTP 503');
});

test('flt_020 Refresh now says the copy came from a mirror and why, and Check now names no source of its own', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const servedFrom = { role: 'mirror', host: 'codeberg.org', fallback: true, mirrorIndex: 1 };
  const why = 'connect 192.0.2.7:443: Connection refused (os error 111), after a-very-long-explanation-without-any-space-in-it-at-all';
  let answer: Record<string, unknown> = {};
  await page.route('**/api/v1/lists/e2e-block/*', async (r) => {
    const op = r.request().url().endsWith('/check') ? 'check' : 'refresh';
    await r.fulfill({ json: { list: 'e2e-block', node: 'home', op, ok: true, outcome: 'unchanged', detail: 'the stored copy is current', elapsedMs: 12, warnings: [], enabled: true, rules: 2, ...answer } });
  });
  await signIn(page);
  await page.goto('/#/lists');
  const refresh = rowOf(page, 'e2e-block').getByTestId('list-refresh-now');
  const notice = page.getByTestId('list-now-notice');

  answer = { servedFrom: { ...servedFrom, addressError: why } };
  await refresh.click();
  await expect(notice).toHaveClass(/\bwarn\b/);
  await expect(notice.locator('p').first()).toHaveText(`Refreshed from codeberg.org; its own address: ${why}`);
  await expect(notice).not.toContainText('failed');
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 900 });

  answer = { servedFrom };
  await refresh.click();
  await expect(notice.locator('p').first()).toHaveText('Refreshed from codeberg.org, not from its own address.');
  await expect(notice).toHaveClass(/\bwarn\b/);

  answer = { servedFrom: { role: 'primary', host: 'lists.example', fallback: false } };
  await refresh.click();
  await expect(notice.locator('p').first()).toHaveText('Refreshed: the stored copy is current.');
  await expect(notice).toHaveClass(/\bok\b/);

  // A check asks the list's own address: where the stored copy came from isn't its source.
  answer = { servedFrom };
  await rowOf(page, 'e2e-block').getByTestId('list-check-now').click();
  await expect(notice.locator('p').first()).toContainText('Works: 2 rules');
  await expect(notice).toHaveClass(/\bok\b/);
  await expect(page.getByTestId('list-now-served')).toHaveCount(0);
});

test('flt_020 Test it says what each mirror gave, by place and host', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  let mirrors: Record<string, unknown>[] = [];
  await page.route('**/api/v1/checks/list', async (r) => {
    await r.fulfill({ json: { ok: true, detail: '2 rules from 2 lines (0 invalid, 0 unsupported)', elapsedMs: 7, rules: 2, warnings: [], ...(mirrors.length ? { mirrors } : {}) } });
  });
  await signIn(page);
  await page.goto('/#/lists');
  await page.getByRole('button', { name: 'Add list' }).click();
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('e2e-tried');
  await page.getByRole('textbox', { name: 'Download from' }).fill('https://lists.example.org/ads.txt');
  const test_it = page.getByRole('button', { name: 'Test it' });
  const result = page.getByTestId('form-action-result');

  await test_it.click();
  await expect(result).toContainText('Works: 2 rules from 2 lines');
  await expect(result).not.toContainText('Mirrors:');
  await expect(result).toHaveClass(/\bok\b/);

  mirrors = [
    { index: 0, host: 'codeberg.org', ok: true, rules: 2 },
    { index: 1, host: 'a-rather-long-mirror-host-name.of-some-cdn.example.net:8443', ok: false, error: 'HTTP 404 Not Found' },
  ];
  await test_it.click();
  await expect(result).toContainText('Mirrors: 1. codeberg.org: 2 rules; 2. a-rather-long-mirror-host-name.of-some-cdn.example.net:8443: HTTP 404 Not Found.');
  await expect(result).toHaveClass(/\bwarn\b/);
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

async function viewerPage(browser: Browser, admin: Page): Promise<Page> {
  const csrf = (await (await admin.request.get('/api/v1/auth/status')).json()).csrfToken as string;
  const made = await admin.request.post('/api/v1/users', { headers: { 'x-csrf-token': csrf }, data: { username: VIEWER.user, password: VIEWER.pass, role: 'viewer' } });
  expect([200, 201, 409], await made.text()).toContain(made.status());
  const context = await browser.newContext({ baseURL: admin.url().split('/#')[0], viewport: { width: 360, height: 800 }, locale: 'en-US' });
  const page = await context.newPage();
  listen(page);
  return page;
}

test('flt_020 a viewer of a Git-managed node opens the mirrors at 360 px without widening the table', async ({ page, browser }) => {
  await signIn(page);
  const viewer = await viewerPage(browser, page);
  await viewer.route('**/api/v1/cluster', async (r) => {
    const body = await (await r.fetch()).json();
    await r.fulfill({ json: { ...body, authority: 'gitops' } });
  });
  await mock(viewer, () => ({
    'e2e-block': { mirrors: [GITLAB, CODEBERG], mirrorsFrom: 'known', servedFrom: { role: 'mirror', host: 'gitlab.com', fallback: true } },
  }));
  await signIn(viewer, VIEWER);
  await viewer.goto('/#/lists');
  const details = mirrorsOf(viewer, 'e2e-block');
  await expect(details.locator('summary')).toBeVisible();
  await expect(rowOf(viewer, 'e2e-block').getByTestId('list-check-now')).toHaveCount(0);
  const widths = () =>
    viewer.evaluate(() => [document.querySelector('section.card .table-wrap')!.scrollWidth, document.documentElement.scrollWidth - document.documentElement.clientWidth]);
  const closed = await widths();
  expect(closed[1]).toBeLessThanOrEqual(0);
  await details.locator('summary').click();
  await expect(addresses(viewer, 'e2e-block')).toHaveText([GITLAB, CODEBERG]);
  expect(await widths()).toEqual(closed);
  // Every address wraps inside the part of the page that shows without scrolling sideways.
  for (const address of await addresses(viewer, 'e2e-block').all()) {
    const box = (await address.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(360);
  }
  await viewer.context().close();
});
