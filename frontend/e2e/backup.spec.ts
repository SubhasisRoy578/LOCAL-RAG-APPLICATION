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

test('downloads backups and restores a backup with duplicate handling', async ({
  page,
}, testInfo) => {
  await createWorkspace(page, 'Backup Source');
  await uploadFiles(page, [textFile('api-guide.txt', fixture('api-guide.txt'))]);
  await processDocuments(page, 1);

  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name: 'Backup & restore', exact: true })
    .click();
  await expect(page.getByRole('heading', { name: 'Backup & restore', level: 1 })).toBeVisible();
  await expect(page.getByText('1 workspace · 1 document in this browser')).toBeVisible();

  // Export one document.
  const [documentDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download document backup' }).click(),
  ]);
  expect(documentDownload.suggestedFilename()).toMatch(
    /^localrag-document-api-guide-txt-\d{4}-\d{2}-\d{2}\.zip$/,
  );

  // Export a full backup and keep the file for the restore.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download full backup' }).click(),
  ]);
  const zipPath = testInfo.outputPath('full-backup.zip');
  await download.saveAs(zipPath);
  await expect(
    page.getByText(
      /localrag-backup-\d{4}-\d{2}-\d{2}\.zip was saved\. It has 1 workspace, 1 document/,
    ),
  ).toBeVisible();

  // The backup file is checked before import.
  await page.locator('input[aria-label="Backup ZIP file"]').setInputFiles(zipPath);
  await expect(page.getByText('The backup is valid. Review the details, then choose Restore backup.')).toBeVisible();
  await expect(
    page.getByText(/in this backup have the same id as items in this browser/),
  ).toBeVisible();

  // Import as copies so the current document stays.
  await page.locator('#conflict-strategy').selectOption('copy');
  await page.getByRole('button', { name: 'Restore backup' }).click();
  const confirmDialog = page.getByRole('dialog');
  await expect(
    confirmDialog.getByRole('heading', { name: 'Restore this backup?' }),
  ).toBeVisible();
  await confirmDialog.getByRole('button', { name: 'Restore backup' }).click();
  await expect(confirmDialog).toBeHidden();
  await expect(
    page.getByText(/Restore complete: 1 document restored \(1 added, 0 replaced, 0 skipped\)/),
  ).toBeVisible();

  await page.getByRole('link', { name: /^Documents/ }).click();
  await expect(page.getByText('2 of 2 documents shown')).toBeVisible();

  // A file that is not a ZIP backup is rejected with a clear message.
  const badPath = testInfo.outputPath('not-a-backup.txt');
  fs.writeFileSync(badPath, 'plain text, not a backup', 'utf8');
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name: 'Backup & restore', exact: true })
    .click();
  await page.locator('input[aria-label="Backup ZIP file"]').setInputFiles(badPath);
  await expect(page.getByText(/This file is not a ZIP archive/)).toBeVisible();
  await expect(page.getByText('Choose backup file')).toBeVisible();
});
