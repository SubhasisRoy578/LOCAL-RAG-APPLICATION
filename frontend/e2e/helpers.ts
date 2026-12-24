import { expect, type BrowserContext, type Page } from '@playwright/test';

export const APP_ORIGIN = 'http://127.0.0.1:4173';

/** Stop model downloads in tests. Only the local app server is reachable. */
export async function blockExternalRequests(context: BrowserContext): Promise<void> {
  await context.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith(APP_ORIGIN) || url.startsWith('http://localhost:4173')) {
      await route.continue();
      return;
    }
    await route.abort('failed');
  });
}

export async function createWorkspace(
  page: Page,
  name: string,
  description = '',
): Promise<void> {
  await page.goto('/workspaces');
  await page.getByRole('button', { name: 'New workspace' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Workspace name').fill(name);
  if (description) await dialog.getByLabel('Description').fill(description);
  await dialog.getByRole('button', { name: 'Create workspace' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
}

export interface UploadFile {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

export async function uploadFiles(page: Page, files: UploadFile[]): Promise<void> {
  await page.goto('/documents');
  await page.locator('input[type="file"]').setInputFiles(files);
  await expect(page.getByRole('heading', { name: `Files to add (${files.length})` })).toBeVisible();
}

export function textFile(name: string, content: string, mimeType = 'text/plain'): UploadFile {
  return { name, mimeType, buffer: Buffer.from(content, 'utf8') };
}

export async function processDocuments(page: Page, count: number): Promise<void> {
  await page
    .getByRole('button', {
      name: `Process ${count} ${count === 1 ? 'document' : 'documents'}`,
      exact: true,
    })
    .click();
  const verb = count === 1 ? 'document was' : 'documents were';
  await expect(
    page.getByText(
      new RegExp(`${count} ${verb} saved, but creating embeddings failed`, 'i'),
    ),
  ).toBeVisible({ timeout: 120_000 });
}

export async function createWorkspaceWithDocuments(
  page: Page,
  workspaceName: string,
  files: UploadFile[],
): Promise<void> {
  await createWorkspace(page, workspaceName);
  await uploadFiles(page, files);
  await processDocuments(page, files.length);
}

export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const result = await page.evaluate(() => {
    const root = document.documentElement;
    const viewport = window.innerWidth;
    const offenders = [...document.querySelectorAll<HTMLElement>('body *')]
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          element,
          tag: element.tagName.toLowerCase(),
          className: typeof element.className === 'string' ? element.className.slice(0, 100) : '',
          right: Math.round(rect.right),
          width: Math.round(rect.width),
          text: (element.textContent ?? '').trim().slice(0, 80),
        };
      })
      .filter((item) => item.right > viewport + 1 && item.width > 0)
      .filter(
        (item) =>
          ![...item.element.children].some((child) => child.getBoundingClientRect().right > viewport + 1),
      )
      .slice(0, 5)
      .map(({ element: _element, ...rest }) => rest);
    return { overflow: root.scrollWidth - viewport, offenders };
  });
  expect(result, JSON.stringify(result.offenders)).toMatchObject({ overflow: expect.any(Number) });
  expect(result.overflow, JSON.stringify(result.offenders)).toBeLessThanOrEqual(1);
}
