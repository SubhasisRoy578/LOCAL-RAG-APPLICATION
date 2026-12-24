import { expect, test } from '@playwright/test';
import {
  blockExternalRequests,
  createWorkspace,
  createWorkspaceWithDocuments,
  expectNoHorizontalOverflow,
  processDocuments,
  textFile,
  uploadFiles,
} from './helpers';

test.beforeEach(async ({ context }) => {
  await blockExternalRequests(context);
});

test('shows empty states, saves theme, and lists settings', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
  await expect(page.getByText('Start with a workspace')).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.getByRole('link', { name: 'Workspaces', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Workspaces', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No workspaces yet' })).toBeVisible();

  await page.getByRole('link', { name: 'Documents', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Create a workspace first' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No documents yet' })).toBeVisible();

  await page.getByRole('link', { name: 'Search', exact: true }).click();
  await page.getByLabel('Query').fill('hello');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No documents to search' })).toBeVisible();

  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Clear all local data' })).toBeDisabled();
  const themeSelect = page.locator('#theme-preference');
  await expect(themeSelect).toHaveValue('system');
  await themeSelect.selectOption('dark');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(page.locator('#theme-preference')).toHaveValue('dark');
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  await expect(page.locator('html')).not.toHaveClass(/dark/);
});

test('creates, validates, edits, searches for, and deletes a workspace', async ({ page }) => {
  await page.goto('/workspaces');
  await page.getByRole('button', { name: 'New workspace' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Create workspace' }).click();
  await expect(dialog.getByText('Enter a workspace name.')).toBeVisible();
  await dialog.getByLabel('Workspace name').fill('Product docs');
  await dialog.getByLabel('Description').fill('Manuals and release notes');
  await dialog.getByRole('button', { name: 'Create workspace' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Product docs', exact: true })).toBeVisible();
  await expect(page.getByText('Manuals and release notes')).toBeVisible();

  await page.getByRole('button', { name: 'New workspace' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Workspace name').fill('product docs');
  await dialog.getByRole('button', { name: 'Create workspace' }).click();
  await expect(dialog.getByText('A workspace with this name already exists.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole('button', { name: 'Edit workspace Product docs' }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Workspace name')).toHaveValue('Product docs');
  await dialog.getByLabel('Workspace name').fill('Product manuals');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Product manuals', exact: true })).toBeVisible();

  await page.getByLabel('Search workspaces').fill('no-such-workspace');
  await expect(page.getByRole('heading', { name: 'No workspaces match your search' })).toBeVisible();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(page.getByRole('heading', { name: 'Product manuals', exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Product manuals', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Delete workspace Product manuals' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Delete workspace' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Deleted Product manuals.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No workspaces yet' })).toBeVisible();
});

test('uploads mixed files, marks invalid files, detects duplicates, and previews text', async ({
  page,
}) => {
  await createWorkspace(page, 'Research');
  await uploadFiles(page, [
    textFile(
      'guide.txt',
      '# LocalRAG test guide\n\nThe API token limit is 100 requests per minute.\nTokens reset each hour.\nRefunds take 5 business days.',
    ),
    textFile(
      'notes.md',
      '# Notes\n\nOffline search and local embeddings keep documents on this device.',
      'text/markdown',
    ),
    textFile('copy-a.txt', 'Duplicate content for the duplicate detector. Same words in two files.'),
    textFile('copy-b.txt', 'Duplicate content for the duplicate detector. Same words in two files.'),
    { name: 'bad.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') },
    { name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) },
  ]);

  await expect(page.getByText('Unsupported file type. Use PDF, TXT or Markdown.')).toBeVisible();
  await expect(page.getByText('This file is empty.')).toBeVisible();
  await expect(page.getByText('2 files have a problem and will be skipped.')).toBeVisible();

  await page.getByRole('button', { name: 'Remove invalid files' }).click();
  await expect(page.getByRole('heading', { name: 'Files to add (4)' })).toBeVisible();
  await processDocuments(page, 4);

  await expect(page.getByRole('button', { name: 'Preview guide.txt' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Preview notes.md' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Preview copy-a.txt' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Preview copy-b.txt' })).toBeVisible();

  await expect(page.getByRole('heading', { name: 'Possible duplicates (1 group)' })).toBeVisible();
  await expect(page.getByText('Same saved text · 2 documents')).toBeVisible();

  await page.getByRole('button', { name: 'Preview guide.txt' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'guide.txt' })).toBeVisible();
  await expect(
    dialog.getByText('The API token limit is 100 requests per minute.'),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Close dialog' }).click();
  await expect(dialog).toBeHidden();

  await page.reload();
  await expect(page.getByRole('button', { name: 'Preview guide.txt' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Preview notes.md' })).toBeVisible();
});

test('renames, searches by keyword, opens citations, and deletes documents', async ({ page }) => {
  await createWorkspaceWithDocuments(page, 'Support', [
    textFile(
      'guide.txt',
      'The API token limit is 100 requests per minute.\nTokens reset each hour.\nRefunds take 5 business days.\nContact support for billing questions.',
    ),
    textFile(
      'notes.md',
      'Office hours are 9 to 5 on weekdays.\nThe API token limit applies to each workspace.',
      'text/markdown',
    ),
  ]);

  await page.getByRole('button', { name: 'Rename guide.txt' }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Document name').fill('product-guide.txt');
  await dialog.getByRole('button', { name: 'Save name' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Renamed document to product-guide.txt.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Preview product-guide.txt' })).toBeVisible();

  await page.getByRole('link', { name: 'Search', exact: true }).click();
  await page.getByLabel('Query').fill('API token limit');
  await page.getByRole('button', { name: 'Search', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Results for “API token limit”' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Open product-guide\.txt, page 1/ })).toBeVisible();
  await expect(page.locator('mark').first()).toBeVisible();
  await expect(page.getByText('Quoted from documents')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Open source 1:/ })).toBeVisible();

  await page.getByRole('button', { name: /^Open source 1:/ }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Cited passage', { exact: true })).toBeVisible();
  await expect(dialog.locator('mark').first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Close dialog' }).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByText('Recent searches')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Search again for API token limit' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Delete API token limit from search history' }).click();
  await expect(
    page.getByRole('button', { name: 'Search again for API token limit' }),
  ).toHaveCount(0);

  await page.getByLabel('Query').fill('xylophone');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No keyword matches' })).toBeVisible();

  await page.getByLabel('Query').fill('API token limit');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('button', { name: /^Open product-guide\.txt, page 1/ }).click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'product-guide.txt' })).toBeVisible();
  await expect(dialog.getByText('Matching chunk 1')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close dialog' }).click();

  await page.getByRole('link', { name: /^Documents/ }).click();
  await page.getByRole('button', { name: 'Delete notes.md' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Delete document' }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByText('Deleted notes.md and its saved text, chunks and embeddings.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Preview notes.md' })).toHaveCount(0);

  await page.getByRole('checkbox', { name: 'Select product-guide.txt' }).check();
  await expect(page.getByText('1 document selected')).toBeVisible();
  await page.getByRole('button', { name: 'Delete selected' }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Delete 1 document' }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByText('Deleted 1 document and their saved text, chunks and embeddings.'),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No documents yet' })).toBeVisible();
});

test('processes a large file and deletes the workspace with its documents', async ({ page }) => {
  const lines: string[] = [];
  for (let index = 0; index < 15_000; index += 1) {
    lines.push(
      `Line ${index}: LocalRAG keeps every document on this device. The API token limit is 100 requests per minute.`,
    );
  }
  const largeContent = lines.join('\n');
  expect(largeContent.length).toBeGreaterThan(1_000_000);

  await createWorkspace(page, 'Large files');
  await uploadFiles(page, [
    textFile('large-guide.txt', largeContent),
    textFile('small-notes.md', '# Small notes\n\nShort markdown file.', 'text/markdown'),
  ]);
  await processDocuments(page, 2);

  await expect(page.getByRole('button', { name: 'Preview large-guide.txt' })).toBeVisible();
  await page.getByRole('button', { name: 'Preview large-guide.txt' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'large-guide.txt' })).toBeVisible();
  await expect(dialog.getByText(/^Line 0: LocalRAG keeps every document/)).toBeVisible();
  await expect(dialog.getByText('Page 1 of 1')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close dialog' }).click();

  await expect(page.getByText('Total LocalRAG data:')).toBeVisible();
  await expect(page.getByText(/KB|MB/).first()).toBeVisible();

  await page.getByRole('link', { name: 'Workspaces', exact: true }).click();
  await page.getByRole('button', { name: 'Delete workspace Large files' }).click();
  const confirm = page.getByRole('dialog');
  await expect(
    confirm.getByText(/This also removes 2 documents from the list and deletes the saved text/),
  ).toBeVisible();
  await confirm.getByRole('button', { name: 'Delete workspace' }).click();
  await expect(confirm).toBeHidden();
  await expect(
    page.getByText('Deleted Large files and 2 documents from this browser.'),
  ).toBeVisible();

  await page.getByRole('link', { name: 'Documents', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Create a workspace first' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No documents yet' })).toBeVisible();
});

test('recovers damaged saved data and clears all local data', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.setItem('localrag.workspaces', '{broken json');
  });
  await page.reload();
  await page.getByRole('link', { name: 'Settings', exact: true }).click();

  const alert = page.getByText('Damaged saved data was found and copied to a backup before reset.');
  await expect(alert).toBeVisible();
  await expect(page.getByText(/Workspace list \(/)).toBeVisible();
  await page.getByRole('button', { name: 'Delete backup copies' }).click();
  await expect(page.getByText('Backup copies were deleted from this browser.')).toBeVisible();
  await expect(alert).toHaveCount(0);

  await createWorkspace(page, 'Temporary workspace');
  await page.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Clear all local data' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Clear all local data?' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Clear data' }).click();
  await expect(dialog).toBeHidden();

  const leftOver = await page.evaluate(() =>
    Object.fromEntries(
      Object.keys(localStorage)
        .filter((key) => key.startsWith('localrag.'))
        .map((key) => [key, localStorage.getItem(key)]),
    ),
  );
  expect(Object.keys(leftOver).filter((key) => key.includes('.backup') || key === 'localrag.searchHistory')).toEqual([]);
  expect(JSON.parse(leftOver['localrag.workspaces'] ?? '[]')).toEqual([]);
  expect(JSON.parse(leftOver['localrag.documents'] ?? '[]')).toEqual([]);
  expect(JSON.parse(leftOver['localrag.settings'] ?? '{"defaultWorkspaceId":null}')).toEqual({
    defaultWorkspaceId: null,
  });
  await expect(page.getByRole('button', { name: 'Clear all local data' })).toBeDisabled();

  await page.getByRole('link', { name: 'Workspaces', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No workspaces yet' })).toBeVisible();
});
