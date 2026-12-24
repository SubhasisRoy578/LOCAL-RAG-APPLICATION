import { expect, test } from '@playwright/test';
import {
  blockExternalRequests,
  createWorkspace,
  expectNoHorizontalOverflow,
  processDocuments,
  textFile,
  uploadFiles,
} from './helpers';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test.beforeEach(async ({ context }) => {
  await blockExternalRequests(context);
});

test('mobile navigation, drawer, pages, and document flow fit the screen', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  const openNav = async (link: string) => {
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: link, exact: true }).click();
    await expect(page.getByRole('button', { name: 'Close navigation' })).toHaveCount(0);
  };

  await openNav('Workspaces');
  await expect(page.getByRole('heading', { name: 'Workspaces', level: 1 })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await createWorkspace(page, 'Mobile docs');
  await expectNoHorizontalOverflow(page);

  await openNav('Documents');
  await expect(page.getByRole('heading', { name: 'Documents', level: 1 })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await uploadFiles(page, [
    textFile('mobile.txt', 'The API token limit is 100 requests per minute on mobile.'),
  ]);
  await expectNoHorizontalOverflow(page);
  await processDocuments(page, 1);
  await expectNoHorizontalOverflow(page);

  await page.getByRole('button', { name: 'Preview mobile.txt' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'mobile.txt' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close dialog' }).click();

  await openNav('Search');
  await expect(page.getByRole('heading', { name: 'Search', level: 1 })).toBeVisible();
  await page.getByLabel('Query').fill('API token limit');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Results for “API token limit”' })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await expect(page.getByRole('button', { name: /^Open mobile\.txt, page 1/ })).toBeVisible();

  await openNav('Insights');
  await expect(page.getByRole('heading', { name: 'Insights', level: 1 })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await openNav('Saved findings');
  await expect(page.getByRole('heading', { name: 'Saved findings', level: 1 })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await openNav('Settings');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.locator('#theme-preference').selectOption('dark');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expectNoHorizontalOverflow(page);

  await openNav('Dashboard');
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  await expect(page.getByText('mobile.txt')).toBeVisible();
  await expectNoHorizontalOverflow(page);
});
