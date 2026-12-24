import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { blockExternalRequests } from './helpers';

const ROUTES: Array<{ path: string; title: string }> = [
  { path: '/', title: 'Dashboard' },
  { path: '/workspaces', title: 'Workspaces' },
  { path: '/documents', title: 'Documents' },
  { path: '/search', title: 'Search' },
  { path: '/insights', title: 'Insights' },
  { path: '/findings', title: 'Saved findings' },
  { path: '/analytics', title: 'Analytics' },
  { path: '/benchmark', title: 'Benchmark' },
  { path: '/backup', title: 'Backup & restore' },
  { path: '/settings', title: 'Settings' },
];

test('production build loads every page with no console errors or failed requests', async ({
  page,
  context,
}) => {
  await blockExternalRequests(context);
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`);
  });
  page.on('requestfailed', (request) => {
    const reason = request.failure()?.errorText ?? '';
    // A fast page change can cancel a lazy chunk in Chrome, Edge or Firefox.
    if (reason === 'net::ERR_ABORTED' || reason === 'NS_BINDING_ABORTED') return;
    problems.push(`requestfailed: ${request.url()} ${reason}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`status ${response.status()}: ${response.url()}`);
  });

  for (const route of ROUTES) {
    await page.goto(route.path, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { level: 1, name: route.title })).toBeVisible();
  }

  // A hard reload on a deep route must still open the same page.
  await page.goto('/settings');
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

  // An unknown path must fall back to the dashboard, not show a server error.
  await page.goto('/no-such-page');
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();

  expect(problems).toEqual([]);
});

test('internal links point to known app pages', async ({ page, context }) => {
  await blockExternalRequests(context);
  const allowed = new Set(ROUTES.map((route) => route.path));
  const seen = new Set<string>();
  for (const route of ROUTES) {
    await page.goto(route.path, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { level: 1, name: route.title })).toBeVisible();
    const hrefs = await page.locator('a[href]').evaluateAll((links) =>
      links.map((link) => link.getAttribute('href') ?? ''),
    );
    for (const href of hrefs) {
      if (href.startsWith('#')) continue;
      const url = new URL(href, 'http://127.0.0.1:4173');
      if (url.origin !== 'http://127.0.0.1:4173') continue;
      seen.add(url.pathname);
      expect(allowed.has(url.pathname), `${route.path} links to ${href}`).toBe(true);
    }
  }
  // The navigation and dashboard links are present in the pages above.
  expect(seen.size).toBeGreaterThanOrEqual(ROUTES.length);
});

test('PWA manifest, icons, theme script and service worker are served as static files', async ({
  request,
}) => {
  const manifestResponse = await request.get('/manifest.webmanifest');
  expect(manifestResponse.status()).toBe(200);
  expect(manifestResponse.headers()['content-type']).toContain('manifest+json');
  const manifest = (await manifestResponse.json()) as {
    name: string;
    start_url: string;
    scope: string;
    display: string;
    icons: Array<{ src: string; sizes: string; type: string }>;
  };
  expect(manifest.start_url).toBe('/');
  expect(manifest.scope).toBe('/');
  expect(manifest.display).toBe('standalone');
  expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
  for (const icon of manifest.icons) {
    const response = await request.get(icon.src);
    expect(response.status(), icon.src).toBe(200);
    expect(response.headers()['content-type'], icon.src).toContain('image/png');
    const body = await response.body();
    expect(body.subarray(1, 4).toString('ascii'), icon.src).toBe('PNG');
    const expected = icon.sizes.split('x').map(Number);
    expect([body.readUInt32BE(16), body.readUInt32BE(20)], icon.src).toEqual(expected);
  }

  const themeResponse = await request.get('/theme-init.js');
  expect(themeResponse.status()).toBe(200);
  expect(themeResponse.headers()['content-type']).toContain('javascript');

  const workerResponse = await request.get('/sw.js');
  expect(workerResponse.status()).toBe(200);
  const worker = await workerResponse.text();
  const precache = JSON.parse(
    worker.match(/const PRECACHE_URLS = (\[[^\]]*\]);/)?.[1] ?? '[]',
  ) as string[];
  const runtime = JSON.parse(
    worker.match(/const RUNTIME_URLS = (\[[^\]]*\]);/)?.[1] ?? '[]',
  ) as string[];
  expect(precache).toContain('/');
  expect(precache).toContain('/index.html');
  expect(precache.some((file) => /^\/assets\/index-.*\.js$/.test(file))).toBe(true);
  expect(precache.some((file) => /^\/assets\/index-.*\.css$/.test(file))).toBe(true);
  expect(precache.every((file) => !file.endsWith('.wasm'))).toBe(true);
  expect(runtime.some((file) => file.endsWith('.wasm'))).toBe(true);
  expect(runtime.some((file) => file.includes('pdf.worker'))).toBe(true);

  const indexResponse = await request.get('/');
  expect(indexResponse.status()).toBe(200);
  const html = await indexResponse.text();
  expect(html).toContain('Content-Security-Policy');
  expect(html).toContain('/theme-init.js');
  expect(html).toContain('/manifest.webmanifest');
});

test('Vercel configuration keeps static assets, PWA files and SPA routes correct', async () => {
  const config = JSON.parse(
    fs.readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'),
  ) as {
    installCommand: string;
    buildCommand: string;
    outputDirectory: string;
    rewrites: Array<{ source: string; destination: string }>;
    headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
  };
  expect(config.installCommand).toBe('cd frontend && npm ci');
  expect(config.buildCommand).toBe('cd frontend && npm run build');
  expect(config.outputDirectory).toBe('frontend/dist');
  expect(config.rewrites).toHaveLength(1);
  expect(config.rewrites[0].destination).toBe('/index.html');
  // The rewrite must not catch built files or PWA files.
  const rewrite = new RegExp(`^${config.rewrites[0].source}$`);
  for (const path of ['/', '/documents', '/settings']) {
    expect(rewrite.test(path), path).toBe(true);
  }
  for (const path of [
    '/assets/index-abc.js',
    '/icons/icon-192.png',
    '/sw.js',
    '/manifest.webmanifest',
    '/theme-init.js',
  ]) {
    expect(rewrite.test(path), path).toBe(false);
  }

  const headerValue = (source: string, key: string) =>
    config.headers.find((entry) => entry.source === source)?.headers.find((h) => h.key === key)
      ?.value;
  expect(headerValue('/assets/(.*)', 'Cache-Control')).toContain('immutable');
  expect(headerValue('/sw.js', 'Cache-Control')).toContain('no-cache');
  expect(headerValue('/index.html', 'Cache-Control')).toContain('no-cache');
  expect(headerValue('/theme-init.js', 'Cache-Control')).toContain('no-cache');
  expect(headerValue('/manifest.webmanifest', 'Cache-Control')).toContain('no-cache');
  expect(headerValue('/manifest.webmanifest', 'Content-Type')).toContain('manifest+json');
  expect(headerValue('/(.*)', 'X-Content-Type-Options')).toBe('nosniff');
  expect(headerValue('/(.*)', 'Referrer-Policy')).toBe('no-referrer');
});

test.describe('service worker', () => {
  test.use({ serviceWorkers: 'allow' });

  test('fresh install, reload and offline use work with the service worker', async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });

    // Fresh browser profile: no saved data, no caches.
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const keys = await caches.keys();
            const key = keys.find((name) => name.startsWith('localrag-precache-'));
            if (!key) return 0;
            const cache = await caches.open(key);
            return (await cache.keys()).length;
          }),
        { timeout: 60_000 },
      )
      .toBeGreaterThan(10);

    // Online reload: still loads and stays controlled by the service worker.
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
      .toBe(true);

    // Offline reload and client-side navigation.
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeVisible();
    // A deep route works offline and after a second reload.
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await page.getByRole('link', { name: 'Search', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Search' })).toBeVisible();
    await context.setOffline(false);

    expect(errors).toEqual([]);
  });
});
