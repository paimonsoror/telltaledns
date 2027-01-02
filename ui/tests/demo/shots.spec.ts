// REQ: DOC-002, DOC-006 — every screenshot on the project site (and the README's dashboard), taken
// on made-up networks: the home network of demo.toml and the Kubernetes apps of k8s.toml, after
// run.sh has started sending them synthetic traffic. Nothing here is real. Not part of the e2e
// suite. The site's pictures are written as PNG to ui/.shots/site/; encode.py makes the JPEGs.
//
// Where a one-node demo can't show something (a cluster, a week of history, a list served by a
// mirror), the page's API answer is replaced here, and the site's caption says "example".
import { expect, test, type Browser, type Page } from '@playwright/test';
import { resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '../../..');
const HOME = 'http://127.0.0.1:28053';
const K8S = 'http://127.0.0.1:28063';
const PASSWORD = 'correct horse battery';
const png = (name: string) => `${repo}/ui/.shots/site/${name}.png`;

type Options = { theme?: 'light' | 'dark'; base?: string; advanced?: boolean; width?: number; height?: number; scale?: number };

async function open(browser: Browser, o: Options = {}) {
  const context = await browser.newContext({
    baseURL: o.base ?? HOME,
    colorScheme: o.theme ?? 'light',
    viewport: { width: o.width ?? 1280, height: o.height ?? 860 },
    deviceScaleFactor: o.scale ?? 1,
    locale: 'en-US',
    timezoneId: 'UTC',
  });
  await context.addInitScript((mode) => localStorage.setItem('telltale.mode.admin', mode), o.advanced ? 'advanced' : 'simple');
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // The demo's devices are on loopback, which reads as masked client IPs (OPS-003): keep that
  // banner out of the pictures.
  await page.route('**/api/v1/system/info', async (route) => {
    const res = await route.fetch();
    const info = await res.json();
    delete info.clientIpsMasked;
    await route.fulfill({ response: res, json: info });
  });
  // The demo network is minutes old, so the period before it has a few stray queries and the
  // dashboard's change arrows read as nonsense ("up 14,099%"). The pictures leave them out: the
  // request for the previous period fails, and the page shows no change.
  await page.route('**/api/v1/stats/summary*', async (route) => {
    if (new URL(route.request().url()).searchParams.has('to')) await route.abort();
    else await route.continue();
  });
  await page.goto('/');
  await page.getByLabel('Username', { exact: true }).fill('admin');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Dashboard' }).first().waitFor();
  // Off the "Sign in" button's spot, so nothing on the next page is left hovered.
  await page.mouse.move(0, 0);
  const close = async () => {
    expect(errors, 'no page errors').toEqual([]);
    await context.close();
  };
  return { page, close };
}

/** The page has settled (no error shown, nothing still loading): then the picture. */
async function snap(page: Page, name: string, settle = 1500) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(settle);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/Loading|Something went wrong/);
  await page.screenshot({ path: png(name) });
}

for (const theme of ['light', 'dark'] as const) {
  test(`dashboard ${theme}`, async ({ browser }) => {
    // The README: sharp on high-density screens.
    const readme = await open(browser, { theme, height: 900, scale: 1.5 });
    await readme.page.getByRole('button', { name: '15 min', exact: true }).click();
    await readme.page.waitForTimeout(3000);
    await readme.page.screenshot({ path: `${repo}/docs/images/dashboard-${theme}.jpg`, type: 'jpeg', quality: 82 });
    await readme.close();
    const site = await open(browser, { theme });
    await site.page.getByRole('button', { name: '15 min', exact: true }).click();
    await snap(site.page, `dashboard-${theme}`, 3000);
    await site.close();
  });

  // REQ: OBS-026 — the traffic map, after two refreshes so growing tiles are marked.
  test(`traffic map ${theme}`, async ({ browser }) => {
    const site = await open(browser, { theme });
    await site.page.goto('/#/traffic');
    await site.page.getByRole('button', { name: 'Services', exact: true }).click();
    await snap(site.page, `traffic-${theme}`, 11_000);
    await site.close();
  });

  // The query log, and "Explain & rule" on a blocked query (it names the list and the rule).
  test(`query log ${theme}`, async ({ browser }) => {
    const site = await open(browser, { theme });
    await site.page.goto('/#/queries');
    await expect(site.page.locator('table.log tbody tr').first()).toBeVisible();
    await snap(site.page, `queries-${theme}`);
    await site.page.goto('/#/queries?status=blocked&name=metrics.tv-vendor.example');
    await site.page.getByRole('button', { name: 'Explain & rule' }).first().click();
    await expect(site.page.getByRole('dialog')).toContainText('ads-and-trackers');
    const line = site.page.getByRole('dialog').getByText('||metrics.tv-vendor.example^').first();
    await expect(line).toBeVisible();
    const at = await line.boundingBox();
    if (!at) throw new Error('no rule line');
    await site.page.mouse.move(960, 400);
    await site.page.mouse.wheel(0, at.y - 800);
    await snap(site.page, `why-${theme}`);
    await site.close();
  });

  // The lists as the demo has them: only the download addresses are made up (mockLists).
  test(`lists ${theme}`, async ({ browser }) => {
    const site = await open(browser, { theme });
    await mockLists(site.page, false);
    await site.page.goto('/#/lists');
    await expect(site.page.locator('strong', { hasText: /^hagezi-pro$/ }).first()).toBeVisible();
    await snap(site.page, `lists-${theme}`);
    await site.close();
  });

  test(`cache ${theme}`, async ({ browser }) => {
    const site = await open(browser, { theme });
    await site.page.goto('/#/cache');
    await expect(site.page.locator('main')).toContainText('Answered from the cache');
    await site.page.waitForTimeout(3000);
    const plot = await site.page.locator('.u-over').first().boundingBox();
    if (!plot) throw new Error('no cache chart');
    await site.page.mouse.move(plot.x + plot.width * 0.9, plot.y + plot.height / 2);
    await site.page.waitForTimeout(500);
    await site.page.screenshot({ path: png(`cache-${theme}`) });
    await site.close();
  });

  test(`settings ${theme}`, async ({ browser }) => {
    const site = await open(browser, { theme });
    await makeTokens(site.page);
    await site.page.goto('/#/settings?tab=tokens');
    await expect(site.page.locator('main')).toContainText('claude-desktop');
    await snap(site.page, `settings-${theme}`);
    await site.close();
  });

  // The demo runs alone, so the cluster is example data: a controller and three resolver pods on
  // two Kubernetes nodes, and a Pi.
  test(`cluster ${theme}`, async ({ browser }) => {
    const site = await open(browser, { theme });
    const version = (await (await site.page.request.get('/api/v1/system/info')).json()).version as string;
    await site.page.route('**/api/v1/cluster', (route) => route.fulfill({ json: exampleCluster(version) }));
    await site.page.route('**/api/v1/cluster/rollout', (route) =>
      route.fulfill({ json: { fromPrimary: true, canaries: ['ephemeral'], bakeSecs: 300, stable: '1.42', stage: 'none', nodes: [] } }),
    );
    await site.page.route('**/api/v1/cluster/versions', (route) => route.fulfill({ json: { items: [], history: 20 } }));
    await site.page.goto('/#/cluster');
    await expect(site.page.locator('main')).toContainText('telltale-0');
    await snap(site.page, `cluster-${theme}`);
    await site.close();
  });

  // REQ: FLT-017 — the Kubernetes apps' server.
  test(`k8s workloads ${theme}`, async ({ browser }) => {
    const site = await open(browser, { theme, base: K8S });
    await site.page.goto('/#/clients?tab=workloads');
    await expect(site.page.getByTestId('workload-row').filter({ hasText: 'media/deploy/jellyfin' })).toBeVisible();
    await snap(site.page, `k8s-workloads-${theme}`);
    await site.close();
  });
}

test('k8s query log, timeline, groups', async ({ browser }) => {
  const site = await open(browser, { base: K8S });
  const { page } = site;
  const row = (name: string) => page.getByTestId('workload-row').filter({ hasText: name });

  const wide = await open(browser, { base: K8S, width: 1408, height: 946, scale: 1280 / 1408 });
  await wide.page.goto('/#/clients?tab=workloads');
  await wide.page.getByTestId('workload-row').filter({ hasText: 'media/deploy/jellyfin' }).getByRole('link', { name: 'Queries', exact: true }).click();
  await expect(wide.page.locator('table.log tbody tr').first()).toBeVisible();
  await snap(wide.page, 'k8s-queries-light');
  await wide.close();

  // The demo is minutes old: its minutes are repeated back over the hour (an example hour).
  await page.route('**/api/v1/clients/*/timeline*', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: fillHour(await res.json()) });
  });
  await page.goto('/#/clients?tab=workloads');
  const day = row('media/deploy/jellyfin');
  await day.getByRole('button', { name: 'Day', exact: true }).or(day.getByRole('link', { name: 'Day', exact: true })).click();
  await page.getByRole('dialog').getByRole('button', { name: '1 h', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('opensubtitles.com');
  await snap(page, 'k8s-timeline-light', 2500);

  await page.goto('/#/groups');
  await expect(page.locator('main')).toContainText('monitoring/deploy/grafana');
  await snap(page, 'k8s-groups-light');
  await site.close();
});

// REQ: FLT-017 — "Add to group…" on a workload, previewed and not saved.
test('k8s add to group', async ({ browser }) => {
  const site = await open(browser, { base: K8S });
  const { page } = site;
  await page.goto('/#/clients?tab=workloads');
  await page.getByTestId('workload-row').filter({ hasText: 'monitoring/ds/log-shipper' }).getByRole('button', { name: 'monitoring/ds/log-shipper' }).click();
  await page.getByRole('menuitem', { name: 'Add to group…' }).click();
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('combobox', { name: 'Group' }).selectOption('infra');
  await drawer.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(drawer.getByTestId('workload-dry-run')).toBeVisible();
  await snap(page, 'k8s-add-group-light');
  await site.close();
});

// REQ: OBS-029 — a week of the heatmap. The demo is minutes old, so the week is example data:
// quiet nights, a morning rise, an evening peak, and a job at 02:00.
test('heatmap', async ({ browser }) => {
  const site = await open(browser, { advanced: true });
  await site.page.route('**/api/v1/stats/heatmap?*', (route) => route.fulfill({ json: exampleWeek() }));
  await site.page.goto('/#/heatmap');
  await expect(site.page.locator('main')).toContainText('The whole network');
  await snap(site.page, 'heatmap-light', 2500);
  await site.close();
});

// REQ: OBS-028 — where queries go.
test('flow', async ({ browser }) => {
  const site = await open(browser, { advanced: true });
  await site.page.goto('/#/flow');
  await site.page.getByRole('button', { name: '15 min', exact: true }).click();
  await expect(site.page.getByTestId('flow-svg')).toBeVisible();
  await snap(site.page, 'flow-light', 2500);
  await site.close();
});

// REQ: OBS-030 — the latency heatmap, on its own.
test('latency heatmap', async ({ browser }) => {
  const site = await open(browser, { advanced: true });
  await site.page.getByTestId('time-heatmap-tab').click();
  const map = site.page.getByTestId('latency-heatmap');
  await map.getByRole('button', { name: '1 h', exact: true }).click();
  await expect(map.getByTestId('latency-heatmap-canvas')).toBeVisible();
  await site.page.mouse.move(0, 0);
  await site.page.waitForTimeout(2500);
  await map.screenshot({ path: png('latency-light') });
  await site.close();
});

// REQ: OBS-031 — the thermostat's rhythm.
test('rhythm', async ({ browser }) => {
  const site = await open(browser, { advanced: true });
  await site.page.goto('/#/clients?device=127.0.3.21&view=rhythm');
  await expect(site.page.getByRole('dialog')).toContainText('every 2.5 s');
  await snap(site.page, 'rhythm-light');
  await site.close();
});

// REQ: OBS-035 — the wall display as a large screen lays it out, with the live queries in a column
// (the strip along the bottom is unreadable at this width), and still: a moving dot caught in a
// picture only sits on a label.
test('wall', async ({ browser }) => {
  const site = await open(browser, { theme: 'dark' });
  await site.page.goto('/#/wall?panels=flow&layout=large&motion=off');
  await expect(site.page.getByTestId('wall-flow')).toBeVisible();
  await expect(site.page.getByTestId('wall-tail')).toHaveAttribute('data-side', 'yes');
  await site.page.waitForTimeout(12_000);
  await site.page.screenshot({ path: png('wall-flow-dark') });
  await site.close();
});

// REQ: OBS-040 — Monitor > Health.
test('service health', async ({ browser }) => {
  const site = await open(browser);
  await site.page.goto('/#/health');
  await expect(site.page.getByTestId('mon-status')).toHaveAttribute('data-level', 'healthy');
  await snap(site.page, 'health-light', 3000);
  await site.close();
});

// REQ: OBS-051 — the dashboard's chart by client.
test('dashboard by client', async ({ browser }) => {
  const site = await open(browser);
  await site.page.getByRole('button', { name: '15 min', exact: true }).click();
  const chart = site.page.getByTestId('dashboard-chart');
  await chart.getByRole('button', { name: 'Clients', exact: true }).click();
  await expect(chart.getByRole('figure', { name: 'Queries by client' })).toBeVisible();
  await snap(site.page, 'clients-light', 3000);
  await site.close();
});

// REQ: FLT-020 — a list on a mirror because its own address failed (example status), with the
// built-in mirrors opened.
test('list mirrors', async ({ browser }) => {
  const site = await open(browser);
  await mockLists(site.page, true);
  await site.page.goto('/#/lists');
  const row = site.page.locator('tbody tr').filter({ has: site.page.locator('strong', { hasText: /^hagezi-pro$/ }) }).first();
  await row.getByTestId('list-mirrors').locator('summary').click();
  await expect(row.getByTestId('list-fallback')).toBeVisible();
  await snap(site.page, 'lists-mirrors-light');
  await site.close();
});

// REQ: FLT-007, FLT-018 — allowed by its own name, blocked for the name it points to: the drawer
// names that one and offers to allow it.
test('blocked by a CNAME target', async ({ browser }) => {
  const site = await open(browser);
  await site.page.goto('/#/queries?status=blocked&name=www.shop.example');
  await site.page.getByTestId('quick-allow-cname').first().click();
  const drawer = site.page.getByRole('dialog');
  const allow = drawer.getByRole('button', { name: /^Allow collect\.tracker\.example\.org/ });
  await expect(allow).toBeVisible();
  await allow.scrollIntoViewIfNeeded();
  await site.page.mouse.move(960, 400);
  await site.page.mouse.wheel(0, -130);
  await snap(site.page, 'allow-cname-light');
  await site.close();
});

/** Tokens to list, made once: a dashboard's, a home automation's, and an AI assistant's. */
async function makeTokens(page: Page) {
  const have = (await (await page.request.get('/api/v1/tokens')).json()).items as unknown[];
  if (have.length) return;
  const csrf = (await (await page.request.get('/api/v1/auth/status')).json()).csrfToken as string;
  for (const data of [
    { name: 'grafana' },
    { name: 'home-assistant' },
    { name: 'claude-desktop', kind: 'agent', scopes: ['analytics:read', 'config:read', 'config:write:rules'] },
  ]) {
    const res = await page.request.post('/api/v1/tokens', { headers: { 'x-csrf-token': csrf }, data });
    expect(res.ok(), `token ${data.name}`).toBe(true);
  }
}

/** The demo's lists are local files; the pictures show them with public-looking addresses. With
 * `fallback`, one of them is on a mirror because its own address failed. */
async function mockLists(page: Page, fallback: boolean) {
  const url = (host: string, path: string) => `https://${host}/${path}`;
  const from: Record<string, string> = {
    'ads-and-trackers': url('lists.example.org', 'ads-and-trackers.txt'),
    'hagezi-pro': url('raw.githubusercontent.com', 'hagezi/dns-blocklists/main/adblock/pro.txt'),
    'smart-tv': url('lists.example.org', 'smart-tv.txt'),
    'malware-domains': url('lists.example.net', 'malware.txt'),
    'school-allow': url('lists.example.org', 'school-allow.txt'),
    'new-list-trial': url('lists.example.net', 'trial.txt'),
  };
  await page.route('**/api/v1/lists', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (const l of body.items as Record<string, unknown>[]) {
      const name = l.name as string;
      l.source = from[name] ?? l.source;
      if (name !== 'hagezi-pro') continue;
      l.mirrorsFrom = 'known';
      l.mirrors = [
        url('gitlab.com', 'hagezi/mirror/-/raw/main/dns-blocklists/adblock/pro.txt'),
        url('codeberg.org', 'hagezi/mirror2/raw/branch/main/dns-blocklists/adblock/pro.txt'),
      ];
      l.servedFrom = fallback
        ? { role: 'mirror', host: 'gitlab.com', fallback: true, mirrorIndex: 0, sinceUnixSeconds: Math.floor(Date.now() / 1000) - 7200, addressError: 'HTTP 503 Service Unavailable' }
        : { role: 'primary', host: 'raw.githubusercontent.com', fallback: false };
    }
    await route.fulfill({ response: res, json: body });
  });
}

/** An example week in 15-minute slots, shaped like a household's. */
function exampleWeek() {
  const slot = 900;
  const now = Math.floor(Date.now() / 1000);
  const end = now - (now % slot) + slot;
  const starts = Array.from({ length: 7 * 96 }, (_, i) => end - (7 * 96 - i) * slot);
  const values = starts.map((at, i) => {
    const hour = (at / 3600) % 24;
    const day = new Date(at * 1000).getUTCDay();
    const weekend = day === 0 || day === 6;
    const morning = 900 * Math.exp(-((hour - (weekend ? 10 : 7.75)) ** 2) / 3);
    const daytime = hour > 7 && hour < 23 ? (weekend ? 900 : 650) : 0;
    const evening = 1900 * Math.exp(-((hour - 20.25) ** 2) / 6);
    const job = hour >= 2 && hour < 2.5 ? 1800 : 0;
    const wobble = 1 + 0.08 * Math.sin(i * 2.3) + 0.05 * Math.sin(i / 7);
    return Math.round((120 + morning + daytime + evening + job) * wobble);
  });
  const iso = (t: number) => new Date(t * 1000).toISOString();
  return { kind: 'network', measure: 'queries', grain: '15m', slotSeconds: slot, precision: 'exact', from: iso(starts[0]), to: iso(now), starts, values, missingNodes: [] };
}

type Lane = { counts: number[]; blocked: number[]; slow: number[]; total: number; blockedTotal: number };
type Timeline = { lanes: Lane[]; queries: number[]; p99Ms: (number | null)[]; coverageFrom?: string | null };

/** The timeline with its first full minute onwards repeated back over the empty part of the window. */
function fillHour(t: Timeline) {
  const first = t.queries.findIndex((n) => n > 0) + 1;
  const span = t.queries.length - first - 1;
  if (first < 1 || span < 1) return t;
  const fill = <T>(a: T[]) => a.map((v, i) => (i < first ? a[first + ((((i - first) % span) + span) % span)] : v));
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  t.queries = fill(t.queries);
  t.p99Ms = fill(t.p99Ms);
  for (const l of t.lanes) {
    l.counts = fill(l.counts);
    l.blocked = fill(l.blocked);
    l.slow = fill(l.slow);
    l.total = sum(l.counts);
    l.blockedTotal = sum(l.blocked);
  }
  t.coverageFrom = null;
  return t;
}

/** An example cluster (T6.14): not a real deployment. */
function exampleCluster(version: string) {
  const node = (o: Record<string, unknown>) => ({
    ephemeral: false, witness: false, protocol: 4, role: 'replica', thisNode: false, eligible: true,
    version, up: true, connected: true, link: 'inbound', lastSeenSecondsAgo: 2, rttMs: 1,
    configSeq: 41, configLag: 0, ready: true, qps: 12, servfailPercent: 0.1, upstreamP90Ms: 18,
    uptimeSeconds: 86_400, restarts: 0, cacheEntries: 3_200, cacheHitPercent: 71, querySharePercent: 20,
    configSource: 'gitops', ...o,
  });
  const pod = (name: string, kube: string, o: Record<string, unknown> = {}) =>
    node({ nodeId: `id-${name}`, site: 'k8s', ephemeral: true, pod: `telltale-resolver-${name}`, kubeNode: kube,
      eligible: false, configSource: undefined, uptimeSeconds: 7_200, ...o });
  const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
  return {
    enabled: true, clusterId: 'example', name: 'home', thisNode: '3f9a1c07d2e84b16', newestConfigSeq: 41, healthy: true,
    authority: 'gitops', conflicts: [],
    checks: [
      { id: 'peers_up', ok: true, summary: 'All 4 peers are up' },
      { id: 'in_sync', ok: true, summary: 'Every node serves configuration version 41' },
      { id: 'serving', ok: true, summary: 'Every node is serving DNS' },
      { id: 'load_balance', ok: true, summary: "Queries are spread evenly over each site's pods" },
    ],
    nodes: [
      node({ nodeId: '3f9a1c07d2e84b16', site: 'k8s', role: 'primary', thisNode: true, link: 'self', rttMs: null,
        pod: 'telltale-0', kubeNode: 'node-a', qps: 14, querySharePercent: 22 }),
      pod('6c9f-2xk4p', 'node-a', { qps: 13, querySharePercent: 21 }),
      pod('6c9f-8hq7d', 'node-b', { qps: 12, querySharePercent: 19 }),
      pod('6c9f-k2m9w', 'node-b', { qps: 12, querySharePercent: 19, ready: false, configLag: 1 }),
      node({ nodeId: 'b81e5d2a90c4f377', site: 'home-pi', rttMs: 4, qps: 12, querySharePercent: 19, configSource: 'file',
        cacheHitPercent: 76 }),
    ],
    events: [
      { at: at(2), kind: 'joined', nodeId: 'id-6c9f-k2m9w', detail: 'a new resolver pod' },
      { at: at(3), kind: 'left', nodeId: 'id-6c9f-r5t1z', detail: 'shut down (scaled in, replaced, or deleted)' },
      { at: at(9), kind: 'published', nodeId: '3f9a1c07d2e84b16', detail: 'version 41' },
      { at: at(9), kind: 'applied', nodeId: 'b81e5d2a90c4f377', detail: 'version 41: 1 blob(s) fetched, 38 ms' },
    ],
  };
}
