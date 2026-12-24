import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'allow' });

test('app shell loads offline after the service worker caches it', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();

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
          const shell = await cache.match('/index.html');
          if (!shell) return 0;
          return (await cache.keys()).length;
        }),
      { timeout: 60_000, message: 'service worker precache did not finish' },
    )
    .toBeGreaterThan(5);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  await expect(page.getByText('Start with a workspace')).toBeVisible();

  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();

  await page.getByRole('link', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Search', level: 1 })).toBeVisible();
  await page.getByLabel('Query').fill('offline');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No documents to search' })).toBeVisible();

  await context.setOffline(false);
});
