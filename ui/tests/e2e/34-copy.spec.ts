// REQ: API-003, API-005, OBS-035 — every Copy button of the UI on a page served over plain HTTP, as a home network has it:
// the browser then gives the page no clipboard API. The page is opened by a host name Chromium maps to the test server, so
// it really is not a secure context; nothing is stubbed to make it so. Each button is tried twice: it copies (read back
// from the browser's clipboard by a page on 127.0.0.1, which may), and, with the copy command refused too, it says so and
// selects the text. Expects the admin 1-ui.spec.ts leaves; run alone, the first `beforeAll` makes it from the setup token.
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { failOnPageErrors } from './page-errors';

const LOCAL = 'http://127.0.0.1:18054';
const PLAIN = 'http://telltale.test:18054';

failOnPageErrors(test);
test.use({
  baseURL: PLAIN,
  viewport: { width: 1280, height: 900 },
  launchOptions: { args: ['--host-resolver-rules=MAP telltale.test 127.0.0.1'] },
});

const UI = resolve(import.meta.dirname, '../..');
const ADMIN = { user: 'admin', pass: 'correct horse battery' };
const CODES = Array.from({ length: 10 }, (_, i) => `code${i}-abcdef`);
const uniq = (prefix: string) => `${prefix}-${Date.now().toString(36)}`;

const NOTE = "Couldn't copy automatically. Select the text and press Ctrl+C (Cmd+C on a Mac), or choose Copy from the selection menu. The button selects it for you.";

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ baseURL: LOCAL });
  const page = await context.newPage();
  await page.goto('/');
  const welcome = page.getByRole('heading', { name: 'Welcome to TelltaleDNS' });
  await expect(welcome.or(page.getByRole('heading', { name: 'Sign in', exact: true }))).toBeVisible();
  if (await welcome.isVisible()) {
    const token = readFileSync(join(UI, '.e2e/data/setup-token'), 'utf8').trim();
    await page.getByLabel('Setup token').fill(token);
    await page.getByLabel('Admin username').fill(ADMIN.user);
    await page.getByLabel('Password (at least 10 characters)').fill(ADMIN.pass);
    await page.getByLabel('Repeat password').fill(ADMIN.pass);
    await page.getByRole('button', { name: 'Create admin and sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Dashboard' }).first()).toBeVisible({ timeout: 30_000 });
  }
  await context.close();
});

async function signIn(page: Page) {
  await page.goto('/');
  await page.getByLabel('Username', { exact: true }).fill(ADMIN.user);
  await page.getByLabel('Password', { exact: true }).fill(ADMIN.pass);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' }).first()).toBeVisible({ timeout: 30_000 });
  // What the whole file is about: this page has no clipboard of its own.
  expect(await page.evaluate(() => [window.isSecureContext, typeof navigator.clipboard])).toEqual([false, 'undefined']);
}

/** Runs `f` on a page of the same browser that may use the clipboard. */
async function clipboard<T>(context: BrowserContext, f: () => Promise<T>): Promise<T> {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: LOCAL });
  const page = await context.newPage();
  try {
    await page.goto(`${LOCAL}/livez`);
    return (await page.evaluate(f)) as T;
  } finally {
    await page.close();
  }
}

/** The browser refuses the copy command too, as one that blocks it does: `false`, no exception. */
const refuseCommand = (page: Page) => page.addInitScript(() => void (document.execCommand = () => false));

/** A button to try: where it is, what it says, and what it should put on the clipboard. */
type Target = { scope: Locator; name: string; said?: string; text: string; done?: () => Promise<unknown> };

const SITES: { id: string; title: string; open: (page: Page) => Promise<Target> }[] = [
  {
    id: 'api_003',
    title: 'Copy on a new API token',
    open: async (page) => {
      await page.goto('/#/settings?tab=tokens');
      const name = uniq('copy-token');
      await page.getByLabel('Token name').fill(name);
      await page.getByRole('button', { name: 'Create token', exact: true }).click();
      const scope = page.locator('.new-token');
      const text = ((await scope.locator('code.token').textContent()) ?? '').trim();
      expect(text).toMatch(/^tt_/);
      const done = async () => {
        const row = page.locator('tbody tr', { hasText: name });
        await row.getByRole('button', { name: 'Revoke', exact: true }).click();
        await row.getByRole('button', { name: 'Really revoke?', exact: true }).click();
        await expect(row).toHaveCount(0);
      };
      return { scope, name: 'Copy', text, done };
    },
  },
  {
    id: 'api_003',
    title: 'Copy codes on two-factor recovery codes',
    open: async (page) => {
      // The admin's account is not enrolled: the page gets the answers, as 17-settings-ux.spec.ts does.
      await page.route(
        (url) => url.pathname === '/api/v1/auth/totp/setup',
        (route) => route.fulfill({ json: { secretBase32: 'JBSWY3DPEHPK3PXP', otpauthUrl: 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP' } }),
      );
      await page.route(
        (url) => url.pathname === '/api/v1/auth/totp/enable',
        (route) => route.fulfill({ json: { codes: CODES } }),
      );
      await page.goto('/#/settings?tab=account');
      await page.getByRole('button', { name: 'Set up two-factor sign-in' }).click();
      await page.getByPlaceholder('123456').fill('123456');
      await page.getByRole('button', { name: 'Turn on', exact: true }).click();
      const scope = page.locator('.notice.warn', { hasText: 'Save these recovery codes now.' });
      await expect(scope.locator('ul.codes li')).toHaveCount(10);
      return { scope, name: 'Copy codes', text: CODES.join('\n') };
    },
  },
  {
    id: 'obs_035',
    title: 'Copy the link on a new wall display',
    open: async (page) => {
      await page.goto('/#/settings?tab=users');
      const name = uniq('copy-wall');
      await page.getByTestId('display-name').fill(name);
      await page.getByTestId('display-create').click();
      const scope = page.getByTestId('display-link');
      const text = ((await scope.locator('p.link').textContent()) ?? '').trim();
      expect(text).toContain(PLAIN);
      const done = async () => {
        const row = page.getByTestId('display-row').filter({ hasText: name });
        await row.getByTestId('display-revoke').click();
        await row.getByTestId('display-revoke').click();
        await expect(row).toHaveCount(0);
      };
      return { scope, name: 'Copy the link', text, done };
    },
  },
  {
    id: 'api_005',
    title: 'Copy curl in the API explorer',
    open: async (page) => {
      const scope = await explorer(page);
      const text = (await scope.getByTestId('explorer-curl-preview').textContent()) ?? '';
      expect(text).toContain('/api/v1/system/info');
      return { scope, name: 'Copy curl', said: 'Copied curl', text };
    },
  },
  {
    id: 'api_005',
    title: 'Copy body in the API explorer',
    open: async (page) => {
      const scope = await explorer(page);
      await scope.getByTestId('explorer-send').click();
      await expect(scope.getByTestId('explorer-response-body')).toContainText('"version"');
      const text = (await scope.getByTestId('explorer-response-body').textContent()) ?? '';
      return { scope: scope.getByTestId('explorer-response'), name: 'Copy body', text };
    },
  },
  {
    // In a drawer, which is the harder place: the copy moves the focus for a moment.
    id: 'api_005',
    title: 'Copy on "Keep it in Git"',
    open: async (page) => {
      const toml = '[[upstream]]\nname = "kept-in-git"\nurl = "tls://1.1.1.1"';
      await page.route('**/api/v1/system/info', async (r) => {
        const res = await r.fetch();
        return r.fulfill({ response: res, json: { ...(await res.json()), configSource: 'gitops' } });
      });
      await page.route('**/api/v1/upstreams/*', (r) => {
        if (r.request().method() !== 'PUT') return r.fallback();
        const dry = new URL(r.request().url()).searchParams.get('dryRun') === 'true';
        return r.fulfill({ json: { applied: !dry, configVersion: 9, impact: dry ? 'Stores it.' : '', warnings: [], ...(dry ? {} : { keepInGit: toml }) } });
      });
      await page.goto('/#/upstreams');
      await page.getByTestId('editor-upstream').getByRole('button', { name: /^Add\b/ }).first().click();
      const drawer = page.getByRole('dialog');
      await drawer.getByRole('textbox', { name: 'Name', exact: true }).fill('kept-in-git');
      await drawer.getByRole('textbox', { name: 'Address', exact: true }).fill('tls://1.1.1.1');
      await drawer.getByRole('button', { name: 'Check', exact: true }).click();
      await drawer.getByRole('button', { name: 'Apply', exact: true }).click();
      const scope = drawer.getByTestId('keep-in-git');
      await expect(scope).toContainText('name = "kept-in-git"');
      return { scope, name: 'Copy', text: toml };
    },
  },
  {
    id: 'api_005',
    title: 'Copy on a top list name',
    open: async (page) => {
      const text = 'a.rather.long.name.copy.e2e.test';
      await page.route('**/api/v1/stats/top?*', (r) =>
        r.fulfill({ json: { items: new URL(r.request().url()).searchParams.get('kind') === 'domains' ? [{ key: text, count: 7 }] : [] } }),
      );
      // The dashboard is already open and has read its lists: read them again.
      await page.reload();
      await page.getByRole('button', { name: /^Details for / }).first().click();
      const scope = page.locator('.tl li.open');
      await expect(scope.locator('.full code')).toHaveText(text);
      return { scope, name: 'Copy', text };
    },
  },
];

/** The API explorer, open on `GET /api/v1/system/info`. */
async function explorer(page: Page) {
  await page.goto('/#/settings?tab=tokens');
  await page.getByTestId('api-explorer-toggle').click();
  await page.getByTestId('explorer-search').fill('/api/v1/system/info');
  await page.getByTestId('explorer-op-GET-/api/v1/system/info').click();
  return page.getByTestId('api-explorer');
}

const selected = (page: Page) => page.evaluate(() => (getSelection()?.toString() ?? '').trim());

for (const site of SITES) {
  test(`${site.id} over plain HTTP, ${site.title} puts the text on the clipboard`, async ({ page, context }) => {
    await signIn(page);
    const t = await site.open(page);
    await clipboard(context, () => navigator.clipboard.writeText('nothing copied yet'));
    await page.bringToFront();
    const button = t.scope.getByRole('button', { name: t.name, exact: true });
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(t.scope.getByRole('button', { name: t.said ?? 'Copied', exact: true })).toBeVisible();
    // Nothing of the way there is left: no text area on the page, and the focus is on the button again.
    expect(await page.evaluate(() => document.querySelectorAll('body > textarea').length)).toBe(0);
    expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe(t.said ?? 'Copied');
    await expect(page.getByTestId('copy-failed')).toHaveCount(0);
    expect(await clipboard(context, () => navigator.clipboard.readText())).toBe(t.text);
    await page.bringToFront();
    await t.done?.();
  });

  test(`${site.id} when the browser lets ${site.title} copy neither way, it says so and selects the text`, async ({ page }) => {
    await refuseCommand(page);
    await signIn(page);
    const t = await site.open(page);
    const button = t.scope.getByRole('button', { name: t.name, exact: true });
    await button.evaluate((e) => e.scrollIntoView({ block: 'end' }));
    await button.click();
    const note = page.getByTestId('copy-failed');
    await expect(note).toHaveText(NOTE);
    await expect(note).toHaveAttribute('role', 'status');
    // Seen, though its button was at the foot of the window.
    await expect(note).toBeInViewport();
    expect(await selected(page)).toBe(t.text.trim());
    expect(await page.getByRole('button', { name: t.said ?? 'Copied' }).count()).toBe(0);
    expect(await page.evaluate(() => document.querySelectorAll('body > textarea').length)).toBe(0);
    await t.done?.();
  });
}

// What is shown once must not be lost: the note does not go by itself, and the next secret starts without it.
test('api_003 the note that a token was not copied stays, and the next token starts without it', async ({ page }) => {
  await refuseCommand(page);
  await signIn(page);
  const first = await SITES[0].open(page);
  await first.scope.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByTestId('copy-failed')).toBeVisible();
  // Longer than a Copied label lasts.
  await page.waitForTimeout(3000);
  await expect(page.getByTestId('copy-failed')).toBeVisible();
  const second = await SITES[0].open(page);
  await expect(second.scope.locator('code.token')).not.toHaveText(first.text);
  await expect(page.getByTestId('copy-failed')).toHaveCount(0);
  await second.done?.();
  await first.done?.();
});

test('api_005 a long response body that cannot be copied is shown whole before it is selected', async ({ page }) => {
  await refuseCommand(page);
  await signIn(page);
  const scope = await explorer(page);
  const filler = 'x'.repeat(200_000);
  await page.route('**/api/v1/system/info', (r) => r.fulfill({ contentType: 'text/plain', body: `${filler}THE END` }));
  await scope.getByTestId('explorer-send').click();
  await expect(scope.getByRole('button', { name: 'Show full response' })).toBeVisible();
  await scope.getByRole('button', { name: 'Copy body', exact: true }).click();
  await expect(page.getByTestId('copy-failed')).toBeVisible();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString().length)).toBe(filler.length + 'THE END'.length);
});

// The note outlives the selection, so it must be true without one.
test('api_003 back on the tab the note claims no selection, and Copy selects the token again', async ({ page }) => {
  await refuseCommand(page);
  await signIn(page);
  const t = await SITES[0].open(page);
  await t.scope.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByTestId('copy-failed')).toBeVisible();
  await page.goto('/#/settings?tab=account');
  await expect(page.locator('.new-token')).toHaveCount(0);
  await page.goto('/#/settings?tab=tokens');
  await expect(page.getByTestId('copy-failed')).toBeVisible();
  expect(await selected(page)).toBe('');
  await expect(page.getByTestId('copy-failed')).not.toContainText('is now selected');
  await t.scope.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect.poll(() => selected(page)).toBe(t.text);
  await t.done?.();
});

// The note is about one Copy: it does not stand by a row opened again, or by text that was never tried.
test('api_005 a top list row opened again has no note from before', async ({ page }) => {
  await refuseCommand(page);
  await signIn(page);
  const t = await SITES[6].open(page);
  await t.scope.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByTestId('copy-failed')).toBeVisible();
  const details = page.getByRole('button', { name: /^Details for / }).first();
  await details.click();
  await expect(page.locator('.tl .full')).toHaveCount(0);
  await details.click();
  await expect(page.locator('.tl .full code')).toHaveText(t.text);
  await expect(page.getByTestId('copy-failed')).toHaveCount(0);
});

test('api_005 another "Keep it in Git" block in the same place has no note from the last one', async ({ page }) => {
  await refuseCommand(page);
  await signIn(page);
  const domains = ['one.copy.e2e.test', 'two.copy.e2e.test'];
  await page.route('**/api/v1/forwards', (r) =>
    r.fulfill({ json: { items: domains.map((domain) => ({ domain, servers: ['192.0.2.1'], source: 'api', stub: false })) } }),
  );
  await page.route('**/api/v1/forwards/*', (r) =>
    r.fulfill({ json: { applied: true, configVersion: 9, impact: '', warnings: [], keepInGit: `# remove ${new URL(r.request().url()).pathname.split('/').pop()}` } }),
  );
  await page.goto('/#/local-dns');
  await page.getByRole('button', { name: `Stop sending ${domains[0]}` }).click();
  const box = page.getByTestId('keep-in-git');
  await expect(box.locator('pre')).toHaveText(`# remove ${domains[0]}`);
  await box.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByTestId('copy-failed')).toBeVisible();
  await page.getByRole('button', { name: `Stop sending ${domains[1]}` }).click();
  await expect(box.locator('pre')).toHaveText(`# remove ${domains[1]}`);
  await expect(page.getByTestId('copy-failed')).toHaveCount(0);
});

test('api_005 a curl command edited after a Copy has no note about the old one', async ({ page }) => {
  await refuseCommand(page);
  await signIn(page);
  const scope = await explorer(page);
  await scope.getByTestId('explorer-search').fill('/api/v1/lists/{name}');
  await scope.getByTestId('explorer-op-PUT-/api/v1/lists/{name}').click();
  await scope.getByTestId('explorer-copy-curl').click();
  await expect(page.getByTestId('copy-failed')).toBeVisible();
  await scope.getByTestId('explorer-path-name').fill('edited');
  await expect(scope.getByTestId('explorer-curl-preview')).toContainText('/api/v1/lists/edited');
  await expect(page.getByTestId('copy-failed')).toHaveCount(0);
});
