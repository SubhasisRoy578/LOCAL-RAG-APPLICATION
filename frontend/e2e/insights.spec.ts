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

test('analyzes, compares, saves findings, and searches several documents together', async ({
  page,
}) => {
  await createWorkspace(page, 'Understanding');
  await uploadFiles(page, [
    textFile('api-guide.txt', fixture('api-guide.txt')),
    textFile('billing-policy.md', fixture('billing-policy.md'), 'text/markdown'),
    textFile('security-overview.md', fixture('security-overview.md'), 'text/markdown'),
  ]);
  await processDocuments(page, 3);

  await page.getByRole('link', { name: 'Insights', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Insights', level: 1 })).toBeVisible();

  await page.locator('#insights-document').selectOption({ label: 'api-guide.txt' });
  await expect(page.getByText('Quoted from document')).toBeVisible();
  await expect(page.getByText(/100 requests per minute/).first()).toBeVisible();
  await expect(page.locator('#insights-document')).toHaveValue(/.+/);

  const citations = page.getByRole('button', { name: /^Open citation:/ });
  expect(await citations.count()).toBeGreaterThan(0);
  await citations.first().click();
  const citationDialog = page.getByRole('dialog');
  await expect(citationDialog.getByText('Cited fact')).toBeVisible();
  await expect(citationDialog.locator('mark').first()).toBeVisible();
  await citationDialog.getByRole('button', { name: 'Close dialog' }).click();
  await expect(citationDialog).toBeHidden();

  await page.getByRole('button', { name: 'Save summary' }).click();
  await expect(
    page.getByText('Saved “Summary of api-guide.txt” to Saved findings.'),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Save key information' }).first().click();
  await expect(page.getByText(/^Saved “Key information from api-guide\.txt”/)).toBeVisible();

  await page.getByRole('button', { name: /^Save keyword / }).first().click();
  await expect(page.getByText(/^Saved “Keyword: /)).toBeVisible();

  await page.locator('#compare-a').selectOption({ label: 'api-guide.txt' });
  await page.locator('#compare-b').selectOption({ label: 'billing-policy.md' });
  await page.getByRole('button', { name: 'Compare documents', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Shared topics', exact: true })).toBeVisible();
  await expect(page.getByText(/Text similarity \d+%/)).toBeVisible();
  await expect(page.getByText('Meaning similarity not available')).toBeVisible();

  const valueSection = page.locator('section[aria-label="Different values"]');
  await expect(valueSection).toBeVisible();
  await expect(valueSection.getByText(/100 requests per minute/).first()).toBeVisible();
  await expect(valueSection.getByText(/50 requests per minute/).first()).toBeVisible();

  await page.getByRole('button', { name: 'Save comparison' }).click();
  await expect(
    page.getByText('Saved “api-guide.txt vs billing-policy.md” to Saved findings.'),
  ).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name: 'Saved findings', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Saved findings', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Summary of api-guide.txt' })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'api-guide.txt vs billing-policy.md' }),
  ).toBeVisible();

  await page.getByRole('button', { name: /^Open finding citation:/ }).first().click();
  const findingDialog = page.getByRole('dialog');
  await expect(findingDialog.getByText('Cited fact')).toBeVisible();
  await findingDialog.getByRole('button', { name: 'Close dialog' }).click();
  await expect(findingDialog).toBeHidden();

  await page.getByRole('button', { name: 'Delete finding Summary of api-guide.txt' }).click();
  await expect(page.getByText('Deleted “Summary of api-guide.txt”.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Summary of api-guide.txt' })).toHaveCount(0);

  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'api-guide.txt vs billing-policy.md' }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Clear all findings' }).click();
  const clearDialog = page.getByRole('dialog');
  await expect(
    clearDialog.getByRole('heading', { name: 'Clear all saved findings?' }),
  ).toBeVisible();
  await clearDialog.getByRole('button', { name: 'Clear findings' }).click();
  await expect(clearDialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'No saved findings yet' })).toBeVisible();

  await page.getByRole('link', { name: 'Search', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Search in api-guide.txt' }).check();
  await page.getByRole('checkbox', { name: 'Search in billing-policy.md' }).check();
  await expect(page.getByText('Searching 2 selected documents together.')).toBeVisible();
  await page.getByLabel('Query').fill('token limit');
  await page.getByRole('button', { name: 'Search', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Results for “token limit”' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Open api-guide\.txt, page 1/ })).toBeVisible();
  await expect(
    page.getByRole('button', { name: /^Open billing-policy\.md, page 1/ }),
  ).toBeVisible();
  await expect(page.getByText(/in 2 selected documents/)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Open security-overview/ })).toHaveCount(0);

  await page.getByRole('checkbox', { name: 'Search in billing-policy.md' }).uncheck();
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText(/in document api-guide\.txt/)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Open api-guide\.txt, page 1/ })).toBeVisible();
  await expect(
    page.getByRole('button', { name: /^Open billing-policy\.md, page 1/ }),
  ).toHaveCount(0);
});
