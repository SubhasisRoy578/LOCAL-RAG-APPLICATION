import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  blockExternalRequests,
  createWorkspace,
  processDocuments,
  textFile,
  uploadFiles,
} from './helpers';

function fixture(name: string): string {
  return fs.readFileSync(new URL(`../tests/fixtures/${name}`, import.meta.url), 'utf8');
}

test.beforeEach(async ({ context }) => {
  await blockExternalRequests(context);
});

test('shows real document, storage and search analytics and exports them', async ({
  page,
}, testInfo) => {
  await createWorkspace(page, 'Analytics Lab');
  await uploadFiles(page, [
    textFile('api-guide.txt', fixture('api-guide.txt')),
    textFile('billing-policy.md', fixture('billing-policy.md'), 'text/markdown'),
  ]);
  await processDocuments(page, 2);

  // Run two searches so the activity and topic charts have real events.
  await page.getByRole('link', { name: 'Search', exact: true }).click();
  await page.getByLabel('Query').fill('token limit');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Results for “token limit”' })).toBeVisible();

  await page.getByLabel('Query').fill('refund policy');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Results for “refund policy”' })).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name: 'Analytics', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Analytics', level: 1 })).toBeVisible();

  // Document, workspace, processing and embedding statistics.
  await expect(page.getByText('2 ready · 0 failed · 0 not processed')).toBeVisible();
  await expect(page.getByText('1 with documents · 0 empty')).toBeVisible();
  await expect(page.getByText('100% of 2 runs', { exact: true })).toBeVisible();
  await expect(page.getByText('0% of 2 runs', { exact: true })).toBeVisible();
  await expect(page.getByText(/chunks have a valid embedding/)).toBeVisible();

  // Charts use data saved in this browser.
  const workspaceChart = page.getByRole('list', { name: 'Documents by workspace' });
  await expect(workspaceChart).toBeVisible();
  await expect(workspaceChart.getByText('Analytics Lab')).toBeVisible();
  const typeChart = page.getByRole('list', { name: 'Documents by file type' });
  await expect(typeChart).toBeVisible();
  await expect(typeChart.getByText('TXT')).toBeVisible();
  await expect(typeChart.getByText('Markdown')).toBeVisible();

  const dailyChart = page.getByRole('group', { name: 'Searches per day, last 14 days' });
  await expect(dailyChart).toBeVisible();
  const topQueries = page.getByRole('list', { name: 'Top search queries' });
  await expect(topQueries.getByText('token limit')).toBeVisible();
  await expect(topQueries.getByText('refund policy')).toBeVisible();
  const topics = page.getByRole('list', { name: 'Frequently searched topics' });
  await expect(topics.getByText('token', { exact: true })).toBeVisible();
  await expect(topics.getByText('refund', { exact: true })).toBeVisible();
  await expect(page.getByText('Recorded searches')).toBeVisible();
  await expect(page.getByText('Average search time')).toBeVisible();

  // Storage and indexing sections show measured data and recent runs.
  await expect(page.getByRole('heading', { name: 'Storage usage' })).toBeVisible();
  await expect(page.getByText('Total stored')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Indexing performance' })).toBeVisible();
  const runsTable = page.locator('table');
  await expect(runsTable.getByText('Document processing').first()).toBeVisible();
  await expect(runsTable.getByText('Embeddings').first()).toBeVisible();

  // Export CSV.
  const [csvDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  expect(csvDownload.suggestedFilename()).toMatch(
    /^localrag-analytics-\d{4}-\d{2}-\d{2}\.csv$/,
  );
  const csvPath = testInfo.outputPath('analytics.csv');
  await csvDownload.saveAs(csvPath);
  const csv = fs.readFileSync(csvPath, 'utf8');
  expect(csv.startsWith('section,metric,label,value\n')).toBe(true);
  expect(csv).toContain('summary,documents,,2\n');
  expect(csv).toContain('summary,workspaces,,1\n');
  expect(csv).toContain('processing,success_rate_percent,,100.00\n');
  expect(csv).toContain('top_query,searches,token limit,1\n');
  expect(csv).toContain('search,total_searches,,2\n');

  // Export JSON.
  const [jsonDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export JSON' }).click(),
  ]);
  expect(jsonDownload.suggestedFilename()).toMatch(
    /^localrag-analytics-\d{4}-\d{2}-\d{2}\.json$/,
  );
  const jsonPath = testInfo.outputPath('analytics.json');
  await jsonDownload.saveAs(jsonPath);
  const payload = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as {
    format: string;
    version: number;
    summary: { documents: number; workspaces: number; validEmbeddings: number };
    search: { totalSearches: number; topQueries: Array<{ query: string }> };
    indexing: { processingRuns: number; embeddingRuns: number };
    storage: { totalBytes: number };
  };
  expect(payload.format).toBe('localrag-analytics');
  expect(payload.version).toBe(1);
  expect(payload.summary).toMatchObject({
    documents: 2,
    workspaces: 1,
    validEmbeddings: 0,
  });
  expect(payload.search.totalSearches).toBe(2);
  expect(payload.search.topQueries.map((entry) => entry.query)).toEqual(
    expect.arrayContaining(['token limit', 'refund policy']),
  );
  expect(payload.indexing).toMatchObject({ processingRuns: 2, embeddingRuns: 2 });
  expect(payload.storage.totalBytes).toBeGreaterThan(0);
});
