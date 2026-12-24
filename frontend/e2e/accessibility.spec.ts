import { createRequire } from 'node:module';
import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import {
  blockExternalRequests,
  createWorkspace,
  expectNoHorizontalOverflow,
  processDocuments,
  textFile,
  uploadFiles,
} from './helpers';

const require = createRequire(import.meta.url);
const AXE_PATH = require.resolve('axe-core/axe.min.js');

function fixture(name: string): string {
  return fs.readFileSync(new URL(`../tests/fixtures/${name}`, import.meta.url), 'utf8');
}

interface AxeViolation {
  id: string;
  impact: string | null;
  help: string;
  nodes: Array<{ target: string; html: string; summary: string }>;
}

interface Issue {
  page: string;
  kind: string;
  details: unknown;
}

async function runAxe(page: Page): Promise<AxeViolation[]> {
  return page.evaluate(async () => {
    interface AxeNode {
      target: unknown[];
      html: string;
      failureSummary?: string;
    }
    interface AxeResult {
      id: string;
      impact: string | null;
      help: string;
      nodes: AxeNode[];
    }
    const axe = (
      window as unknown as {
        axe: {
          run: (
            context: Document,
            options: Record<string, unknown>,
          ) => Promise<{ violations: AxeResult[] }>;
        };
      }
    ).axe;
    const result = await axe.run(document, {
      resultTypes: ['violations'],
      rules: { 'color-contrast': { enabled: true } },
    });
    return result.violations.map((item) => ({
      id: item.id,
      impact: item.impact,
      help: item.help,
      nodes: item.nodes.slice(0, 6).map((node) => ({
        target: node.target.map(String).join(' '),
        html: node.html.slice(0, 240),
        summary: (node.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 300),
      })),
    }));
  });
}

async function findSmallText(page: Page) {
  return page.evaluate(() => {
    interface SmallItem {
      text: string;
      size: number;
      tag: string;
      className: string;
    }
    const found: SmallItem[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
      const element = node.parentElement;
      if (text && element) {
        const tag = element.tagName.toLowerCase();
        const skipped =
          ['script', 'style', 'noscript', 'option', 'title'].includes(tag) ||
          element.closest('[aria-hidden="true"]') !== null ||
          element.closest('.sr-only') !== null;
        if (!skipped) {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          const size = Number.parseFloat(style.fontSize);
          if (
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            rect.width > 1 &&
            rect.height > 1 &&
            size < 12
          ) {
            found.push({
              text: text.slice(0, 60),
              size,
              tag,
              className: typeof element.className === 'string' ? element.className.slice(0, 120) : '',
            });
          }
        }
      }
      node = walker.nextNode();
    }
    return found
      .filter(
        (item, index) =>
          found.findIndex(
            (other) =>
              other.text === item.text &&
              other.size === item.size &&
              other.className === item.className,
          ) === index,
      )
      .slice(0, 20);
  });
}

async function audit(page: Page, label: string, issues: Issue[]): Promise<void> {
  // Wait for finite entrance animations so Firefox measures settled colors.
  await page.evaluate(async () => {
    const finite = document.getAnimations().filter((animation) => {
      if (animation.playState !== 'running') return false;
      const timing = animation.effect?.getComputedTiming();
      return timing?.iterations !== Infinity;
    });
    await Promise.race([
      Promise.all(finite.map((animation) => animation.finished.catch(() => undefined))),
      new Promise((resolve) => setTimeout(resolve, 800)),
    ]);
  });
  const violations = await runAxe(page);
  if (violations.length > 0) {
    issues.push({ page: label, kind: 'axe', details: violations });
  }
  const small = await findSmallText(page);
  if (small.length > 0) {
    issues.push({ page: label, kind: 'small-text', details: small });
  }
}

async function openAndAudit(
  page: Page,
  route: string,
  label: string,
  issues: Issue[],
  ready?: () => Promise<void>,
): Promise<void> {
  await page.goto(route);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  if (ready) await ready();
  await audit(page, label, issues);
}

test.beforeEach(async ({ context }) => {
  await blockExternalRequests(context);
  await context.addInitScript({ path: AXE_PATH });
});

test.describe('accessibility audit', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('all pages have no automated accessibility violations and readable text', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await createWorkspace(page, 'Accessibility Lab');
    await uploadFiles(page, [
      textFile('api-guide.txt', fixture('api-guide.txt')),
      textFile('billing-policy.md', fixture('billing-policy.md'), 'text/markdown'),
      textFile('security-overview.md', fixture('security-overview.md'), 'text/markdown'),
    ]);
    await processDocuments(page, 3);

    const issues: Issue[] = [];

    await page.goto('/documents');
    await expect(page.getByRole('button', { name: 'Preview api-guide.txt' })).toBeVisible();
    await audit(page, 'Documents', issues);

    // Show the upload queue with an unprocessed file.
    await page.locator('input[type="file"]').setInputFiles([
      textFile('queued-notes.md', '# Queued notes\n\nA short markdown file.', 'text/markdown'),
    ]);
    await expect(page.getByRole('heading', { name: 'Files to add (1)' })).toBeVisible();
    await audit(page, 'Documents upload queue', issues);
    await page.getByRole('button', { name: 'Remove queued-notes.md from the list' }).click();

    await openAndAudit(page, '/', 'Dashboard', issues, async () => {
      await expect(page.getByRole('link', { name: /Accessibility Lab/ }).first()).toBeVisible();
    });

    await openAndAudit(page, '/workspaces', 'Workspaces', issues, async () => {
      await expect(page.getByRole('heading', { name: 'Accessibility Lab' })).toBeVisible();
    });
    await page.getByRole('button', { name: 'New workspace' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await audit(page, 'Workspaces create dialog', issues);
    await page.getByRole('button', { name: 'Close dialog' }).click();

    await openAndAudit(page, '/search', 'Search results', issues, async () => {
      await page.getByLabel('Query').fill('token limit');
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Results for “token limit”' })).toBeVisible();
    });
    await page.getByRole('button', { name: /^Open api-guide\.txt, page 1/ }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByText('Matching chunk').first()).toBeVisible();
    await audit(page, 'Search document viewer dialog', issues);
    await page.getByRole('button', { name: 'Close dialog' }).click();

    await openAndAudit(page, '/insights', 'Insights document analysis', issues, async () => {
      await page.locator('#insights-document').selectOption({ label: 'api-guide.txt' });
      await expect(page.getByText('Quoted from document')).toBeVisible();
    });
    await page.getByRole('button', { name: /^Open citation:/ }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await audit(page, 'Insights citation dialog', issues);
    await page.getByRole('button', { name: 'Close dialog' }).click();

    await page.getByRole('button', { name: 'Save summary' }).click();
    await expect(page.getByText('Saved “Summary of api-guide.txt” to Saved findings.')).toBeVisible();
    await page.locator('#compare-a').selectOption({ label: 'api-guide.txt' });
    await page.locator('#compare-b').selectOption({ label: 'billing-policy.md' });
    await page.getByRole('button', { name: 'Compare documents', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Shared topics', exact: true })).toBeVisible();
    await audit(page, 'Insights comparison', issues);

    await openAndAudit(page, '/findings', 'Saved findings', issues, async () => {
      await expect(page.getByRole('heading', { name: 'Summary of api-guide.txt' })).toBeVisible();
    });
    await page.getByRole('button', { name: /^Open finding citation:/ }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await audit(page, 'Saved findings citation dialog', issues);
    await page.getByRole('button', { name: 'Close dialog' }).click();

    await openAndAudit(page, '/analytics', 'Analytics', issues, async () => {
      await expect(page.getByRole('heading', { name: 'Storage usage' })).toBeVisible();
    });

    await openAndAudit(page, '/benchmark', 'Benchmark', issues, async () => {
      await expect(page.getByRole('button', { name: 'Run benchmark' })).toBeVisible();
    });

    await openAndAudit(page, '/backup', 'Backup and restore', issues, async () => {
      await expect(page.getByRole('heading', { name: 'Restore from a backup' })).toBeVisible();
    });

    await openAndAudit(page, '/settings', 'Settings', issues, async () => {
      await expect(page.getByRole('heading', { name: 'General' })).toBeVisible();
    });

    // Check dark theme pages too.
    await page.locator('#theme-preference').selectOption('dark');
    await expect(page.locator('html')).toHaveClass(/dark/);
    await audit(page, 'Settings dark', issues);
    await page.getByRole('button', { name: 'Clear all local data' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await audit(page, 'Settings clear data dialog dark', issues);
    await page.getByRole('button', { name: 'Close dialog' }).click();

    await openAndAudit(page, '/', 'Dashboard dark', issues, async () => {
      await expect(page.getByRole('link', { name: /Accessibility Lab/ }).first()).toBeVisible();
    });
    await openAndAudit(page, '/workspaces', 'Workspaces dark', issues, async () => {
      await expect(page.getByRole('heading', { name: 'Accessibility Lab' })).toBeVisible();
    });
    await openAndAudit(page, '/documents', 'Documents dark', issues, async () => {
      await expect(page.getByRole('button', { name: 'Preview api-guide.txt' })).toBeVisible();
    });
    await openAndAudit(page, '/search', 'Search results dark', issues, async () => {
      await page.getByLabel('Query').fill('token limit');
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Results for “token limit”' })).toBeVisible();
    });
    await openAndAudit(page, '/insights', 'Insights dark', issues, async () => {
      await page.locator('#insights-document').selectOption({ label: 'api-guide.txt' });
      await expect(page.getByText('Quoted from document')).toBeVisible();
    });
    await openAndAudit(page, '/findings', 'Saved findings dark', issues, async () => {
      await expect(page.getByRole('heading', { name: 'Summary of api-guide.txt' })).toBeVisible();
    });
    await openAndAudit(page, '/analytics', 'Analytics dark', issues, async () => {
      await expect(page.getByRole('heading', { name: 'Storage usage' })).toBeVisible();
    });
    await openAndAudit(page, '/benchmark', 'Benchmark dark', issues, async () => {
      await expect(page.getByRole('button', { name: 'Run benchmark' })).toBeVisible();
    });
    await openAndAudit(page, '/backup', 'Backup dark', issues, async () => {
      await expect(page.getByRole('heading', { name: 'Restore from a backup' })).toBeVisible();
    });

    if (issues.length > 0) {
      throw new Error(JSON.stringify(issues, null, 2));
    }
  });
});

interface TabInfo {
  index: number;
  tag: string;
  visible: boolean;
  indicator: boolean;
  outline: string;
  shadow: string;
}

async function installTabList(page: Page) {
  return page.evaluate(() => {
    const selector =
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const elements = [...document.querySelectorAll<HTMLElement>(selector)].filter((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return (
        element.tabIndex >= 0 &&
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        rect.width > 0 &&
        element.closest('[hidden]') === null
      );
    });
    (window as unknown as { __a11yTabEls: HTMLElement[] }).__a11yTabEls = elements;
    return {
      count: elements.length,
      hidden: elements
        .filter((element) => element.closest('[aria-hidden="true"]') !== null)
        .map((element) => element.outerHTML.slice(0, 160)),
      names: elements.map((element) => {
        const label = (
          element.getAttribute('aria-label') ??
          element.textContent ??
          element.getAttribute('title') ??
          ''
        )
          .trim()
          .replace(/\s+/g, ' ')
          .slice(0, 45);
        return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''} "${label}"`;
      }),
    };
  });
}

async function activeTabInfo(page: Page): Promise<TabInfo> {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    const elements = (window as unknown as { __a11yTabEls: HTMLElement[] }).__a11yTabEls;
    if (!element || element === document.body) {
      return { index: -1, tag: 'body', visible: false, indicator: false, outline: '', shadow: '' };
    }
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const visible =
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      rect.width > 1 &&
      rect.height > 1;
    const outlineWidth = Number.parseFloat(style.outlineWidth || '0');
    const outlineVisible =
      style.outlineStyle !== 'none' && style.outlineStyle !== 'hidden' && outlineWidth >= 2;
    const shadowVisible = Boolean(style.boxShadow) && style.boxShadow !== 'none';
    return {
      index: elements.indexOf(element),
      tag: element.tagName.toLowerCase(),
      visible,
      indicator: outlineVisible || shadowVisible,
      outline: `${style.outlineStyle} ${style.outlineWidth}`,
      shadow: style.boxShadow,
    };
  });
}

async function checkPageKeyboardReach(page: Page, route: string): Promise<void> {
  await page.goto(route);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForTimeout(250);
  const { count, hidden, names } = await installTabList(page);
  expect(hidden, `focusable elements inside aria-hidden on ${route}`).toEqual([]);
  expect(count, `no focusable controls on ${route}`).toBeGreaterThan(0);

  const seen = new Set<number>();
  const failures: string[] = [];
  for (let step = 0; step < count + 3; step += 1) {
    await page.keyboard.press('Tab');
    const info = await activeTabInfo(page);
    if (info.index === -1) {
      if (seen.size < count) {
        failures.push(
          `focus left the page after ${seen.size} of ${count} controls at step ${step} on ${route}`,
        );
      }
      break;
    }
    if (seen.has(info.index)) break;
    seen.add(info.index);
    if (!info.visible) {
      failures.push(`focused control is not visible: ${names[info.index]} on ${route}`);
    }
    if (!info.indicator) {
      failures.push(
        `no visible focus indicator: ${names[info.index]} on ${route} (${info.outline}; shadow ${info.shadow})`,
      );
    }
  }
  const unreachable = names.filter((_, index) => !seen.has(index));
  if (seen.size === count) {
    // All controls were reached; no need to press Tab again to return to the start.
  }
  expect(failures, `keyboard failures on ${route}`).toEqual([]);
  expect(unreachable, `controls not reachable by Tab on ${route}`).toEqual([]);
}

test.describe('keyboard navigation and focus', () => {
  test('every control on every page is reachable by Tab with a visible focus indicator', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await createWorkspace(page, 'Keyboard Lab');
    await uploadFiles(page, [
      textFile('api-guide.txt', fixture('api-guide.txt')),
      textFile('billing-policy.md', fixture('billing-policy.md'), 'text/markdown'),
    ]);
    await processDocuments(page, 2);

    // Add search history and one saved finding so those pages show real controls.
    await page.goto('/search');
    await page.getByLabel('Query').fill('token limit');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Results for “token limit”' })).toBeVisible();
    await page.goto('/insights');
    await page.locator('#insights-document').selectOption({ label: 'api-guide.txt' });
    await expect(page.getByText('Quoted from document')).toBeVisible();
    await page.getByRole('button', { name: 'Save summary' }).click();
    await expect(page.getByText('Saved “Summary of api-guide.txt” to Saved findings.')).toBeVisible();

    for (const route of [
      '/',
      '/workspaces',
      '/documents',
      '/search',
      '/insights',
      '/findings',
      '/analytics',
      '/benchmark',
      '/backup',
      '/settings',
    ]) {
      await checkPageKeyboardReach(page, route);
    }
  });

  test('skip link, navigation state, dialogs, and mobile drawer work with the keyboard', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();

    // Skip link is the first Tab stop, becomes visible, and moves focus to main content.
    await page.keyboard.press('Tab');
    const skipLink = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      const rect = element?.getBoundingClientRect();
      return {
        text: (element?.textContent ?? '').trim(),
        visible: Boolean(rect && rect.width > 10 && rect.height > 10),
      };
    });
    expect(skipLink).toEqual({ text: 'Skip to content', visible: true });
    await page.keyboard.press('Enter');
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.id ?? ''))
      .toBe('main-content');

    // Navigation links are reachable and mark the current page.
    await page.goto('/search');
    await expect(page.getByRole('heading', { name: 'Search', level: 1 })).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    await expect(nav.getByRole('link', { name: 'Search', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await nav.getByRole('link', { name: 'Analytics', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Analytics', level: 1 })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Analytics', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );

    // Dialog: focus starts inside, Tab and Shift+Tab stay inside, Escape returns focus.
    await page.goto('/workspaces');
    await expect(page.getByRole('heading', { name: 'Workspaces', level: 1 })).toBeVisible();
    const trigger = page.getByRole('button', { name: 'New workspace' });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))))
      .toBe(true);
    for (let index = 0; index < 10; index += 1) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        const style = element ? getComputedStyle(element) : null;
        return {
          inside: Boolean(element?.closest('[role="dialog"]')),
          indicator: Boolean(
            style &&
              ((style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2) ||
                (style.boxShadow && style.boxShadow !== 'none')),
          ),
        };
      });
      expect(inside.inside).toBe(true);
      expect(inside.indicator).toBe(true);
    }
    await dialog.getByRole('button', { name: 'Close dialog' }).focus();
    await page.keyboard.press('Shift+Tab');
    expect(
      await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))),
    ).toBe(true);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();

    // Mobile drawer: focus moves into it, stays inside, Escape closes and returns focus.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
    const openNavigation = page.getByRole('button', { name: 'Open navigation' });
    await openNavigation.focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: 'Navigation menu' });
    await expect(drawer).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close navigation' })).toBeFocused();
    for (let index = 0; index < 20; index += 1) {
      await page.keyboard.press('Tab');
      expect(
        await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]'))),
      ).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(openNavigation).toBeFocused();

    // A navigation link in the drawer closes it and moves to the page.
    await openNavigation.click();
    await expect(drawer).toBeVisible();
    await drawer.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(drawer).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  });
});

test.describe('responsive layouts', () => {
  test('pages fit mobile, tablet, and desktop screens without horizontal overflow', async ({
    page,
  }) => {
    test.setTimeout(300_000);
    await createWorkspace(page, 'Responsive Lab');
    await uploadFiles(page, [
      textFile('api-guide.txt', fixture('api-guide.txt')),
      textFile('billing-policy.md', fixture('billing-policy.md'), 'text/markdown'),
    ]);
    await processDocuments(page, 2);
    await page.goto('/search');
    await page.getByLabel('Query').fill('token limit');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Results for “token limit”' })).toBeVisible();
    await page.goto('/insights');
    await page.locator('#insights-document').selectOption({ label: 'api-guide.txt' });
    await expect(page.getByText('Quoted from document')).toBeVisible();
    await page.getByRole('button', { name: 'Save summary' }).click();
    await expect(page.getByText('Saved “Summary of api-guide.txt” to Saved findings.')).toBeVisible();

    const viewports = [
      { name: 'mobile', width: 390, height: 844 },
      { name: 'tablet', width: 768, height: 1024 },
      { name: 'desktop', width: 1280, height: 900 },
      { name: 'wide desktop', width: 1440, height: 900 },
    ];
    const routes: Array<{
      route: string;
      title: string;
      ready?: (page: Page) => Promise<void>;
    }> = [
      { route: '/', title: 'Dashboard', ready: async (p) => expect(p.getByRole('link', { name: /Responsive Lab/ }).first()).toBeVisible() },
      { route: '/workspaces', title: 'Workspaces', ready: async (p) => expect(p.getByRole('heading', { name: 'Responsive Lab' })).toBeVisible() },
      { route: '/documents', title: 'Documents', ready: async (p) => expect(p.getByRole('button', { name: 'Preview api-guide.txt' })).toBeVisible() },
      {
        route: '/search',
        title: 'Search',
        ready: async (p) => {
          await p.getByLabel('Query').fill('token limit');
          await p.getByRole('button', { name: 'Search', exact: true }).click();
          await expect(p.getByRole('heading', { name: 'Results for “token limit”' })).toBeVisible();
        },
      },
      {
        route: '/insights',
        title: 'Insights',
        ready: async (p) => {
          await p.locator('#insights-document').selectOption({ label: 'api-guide.txt' });
          await expect(p.getByText('Quoted from document')).toBeVisible();
        },
      },
      { route: '/findings', title: 'Saved findings', ready: async (p) => expect(p.getByRole('heading', { name: 'Summary of api-guide.txt' })).toBeVisible() },
      { route: '/analytics', title: 'Analytics', ready: async (p) => expect(p.getByRole('heading', { name: 'Storage usage' })).toBeVisible() },
      { route: '/benchmark', title: 'Benchmark', ready: async (p) => expect(p.getByRole('button', { name: 'Run benchmark' })).toBeVisible() },
      { route: '/backup', title: 'Backup & restore', ready: async (p) => expect(p.getByRole('heading', { name: 'Restore from a backup' })).toBeVisible() },
      { route: '/settings', title: 'Settings', ready: async (p) => expect(p.getByRole('heading', { name: 'General' })).toBeVisible() },
    ];

    for (const viewport of viewports) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      for (const item of routes) {
        await page.goto(item.route);
        await expect(
          page.getByRole('heading', { name: item.title, level: 1 }),
          `${item.title} on ${viewport.name}`,
        ).toBeVisible();
        if (item.ready) await item.ready(page);
        await expectNoHorizontalOverflow(page);
        if (viewport.width < 1024) {
          const openButton = page.getByRole('button', { name: 'Open navigation' });
          if (await openButton.isVisible()) {
            await openButton.click();
            const drawer = page.getByRole('dialog', { name: 'Navigation menu' });
            await expect(drawer).toBeVisible();
            await expectNoHorizontalOverflow(page);
            await page.getByRole('button', { name: 'Close navigation' }).click();
            await expect(drawer).toBeHidden();
          }
        }
      }
    }
  });
});

test.describe('unsupported browser features', () => {
  test('shows clear messages when offline app files, storage protection, and the model cache are unsupported', async ({
    page,
    context,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, get: () => undefined });
      Object.defineProperty(navigator, 'storage', { configurable: true, get: () => undefined });
      Object.defineProperty(window, 'caches', { configurable: true, get: () => undefined });
    });
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    await expect(page.getByText('This browser does not support offline app files.').first()).toBeVisible();
    await expect(page.getByText('This browser does not offer storage protection.').first()).toBeVisible();
    await expect(page.getByText('Not available in this browser').first()).toBeVisible();
    await page.goto('/documents');
    await expect(page.getByRole('heading', { name: 'Documents', level: 1 })).toBeVisible();
    await expect(
      page.getByText('Browser storage estimate is not available in this browser.'),
    ).toBeVisible();
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();

    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(page.getByText(/cannot open LocalRAG without the internet/)).toBeVisible();
    await context.setOffline(false);
  });

  test('shows a clear message when this browser has no local document storage', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'indexedDB', { configurable: true, get: () => undefined });
    });
    await page.goto('/analytics');
    await expect(page.getByRole('heading', { name: 'Analytics', level: 1 })).toBeVisible();
    await expect(page.getByText('This browser does not support local document storage.')).toBeVisible();

    await createWorkspace(page, 'No IndexedDB');
    await uploadFiles(page, [textFile('note.txt', 'Keyword search still works in this test file.')]);
    await page.getByRole('button', { name: 'Process 1 document', exact: true }).click();
    await expect(page.getByText('This browser does not support local document storage.')).toBeVisible();
  });

  test('shows a clear message when browser storage is blocked', async ({ page }) => {
    await page.addInitScript(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function setItem(key: string, value: string) {
        if (String(key).startsWith('localrag.')) {
          throw new DOMException('Storage is blocked', 'SecurityError');
        }
        return original.call(this, key, value);
      };
    });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Dashboard', level: 1 })).toBeVisible();
    await expect(
      page.getByText(/The latest changes could not be saved in this browser/),
    ).toBeVisible();
  });

  test('shows a clear message when background workers are unsupported', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'Worker', { configurable: true, get: () => undefined });
    });
    await createWorkspace(page, 'No Workers');
    await uploadFiles(page, [textFile('note.txt', 'Keyword search still works in this test file.')]);
    await page.getByRole('button', { name: 'Process 1 document', exact: true }).click();
    await expect(
      page.getByText(
        'This browser does not support background workers. Keyword search and saved documents still work.',
      ).first(),
    ).toBeVisible({ timeout: 30_000 });
  });
});
