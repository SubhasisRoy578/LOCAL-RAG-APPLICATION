import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FINDINGS_KEY,
  MAX_FINDINGS,
  addFinding,
  loadFindings,
  removeFinding,
  sanitizeFindings,
  saveFindings,
  type SavedFinding,
} from '@/lib/findings';
import { clearAllData, getRecoveryBackups } from '@/lib/storage';
import type { InsightCitation } from '@/lib/insights';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  failWrites = false;

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error('QuotaExceededError');
    this.map.set(key, String(value));
  }
}

let memory: MemoryStorage;

beforeEach(() => {
  memory = new MemoryStorage();
  vi.stubGlobal('localStorage', memory);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeCitation(overrides: Partial<InsightCitation> = {}): InsightCitation {
  return {
    chunkId: 'doc-api:0',
    documentId: 'doc-api',
    documentName: 'api-guide.txt',
    page: 1,
    chunkIndex: 0,
    quote: 'The API token limit is 100 requests per minute for every account.',
    ...overrides,
  };
}

function makeFinding(overrides: Partial<SavedFinding> = {}): SavedFinding {
  return {
    id: 'finding-1',
    kind: 'summary',
    title: 'Summary of api-guide.txt',
    text: 'The API token limit is 100 requests per minute for every account.',
    citations: [makeCitation()],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('saved findings storage', () => {
  it('drops findings without a citation and keeps valid citations', () => {
    const clean = sanitizeFindings([
      makeFinding(),
      makeFinding({ id: 'no-citations', citations: [] }),
      makeFinding({
        id: 'bad-citation',
        citations: [{ ...makeCitation(), quote: '   ' }],
      }),
      makeFinding({ id: 'bad-kind', kind: 'other' as SavedFinding['kind'] }),
      makeFinding({ id: 'finding-1' }),
      null,
      'text',
    ]);
    expect(clean).toHaveLength(1);
    expect(clean[0]).toMatchObject({
      id: 'finding-1',
      kind: 'summary',
      title: 'Summary of api-guide.txt',
    });
    expect(clean[0].citations).toEqual([makeCitation()]);
    expect(sanitizeFindings('not an array')).toEqual([]);
  });

  it('does not save the same finding twice and keeps citations', () => {
    const input = {
      kind: 'summary' as const,
      title: 'Summary of api-guide.txt',
      text: 'The API token limit is 100 requests per minute for every account.',
      citations: [makeCitation()],
    };
    const first = addFinding([], input, new Date('2026-01-01T00:00:00.000Z'));
    expect(first.duplicate).toBe(false);
    expect(first.entries).toHaveLength(1);
    expect(first.finding.citations).toEqual([makeCitation()]);
    expect(first.finding.createdAt).toBe('2026-01-01T00:00:00.000Z');

    const second = addFinding(first.entries, input, new Date('2026-02-01T00:00:00.000Z'));
    expect(second.duplicate).toBe(true);
    expect(second.entries).toBe(first.entries);
    expect(second.finding.id).toBe(first.finding.id);

    const different = addFinding(
      first.entries,
      { ...input, citations: [makeCitation({ quote: 'Refunds take 5 business days.' })] },
      new Date('2026-02-01T00:00:00.000Z'),
    );
    expect(different.duplicate).toBe(false);
    expect(different.entries).toHaveLength(2);
  });

  it('caps saved findings and removes one by id', () => {
    let entries: SavedFinding[] = [];
    for (let index = 0; index < MAX_FINDINGS + 5; index += 1) {
      entries = addFinding(entries, {
        kind: 'key-fact',
        title: `Finding ${index}`,
        text: `Fact number ${index}.`,
        citations: [makeCitation({ quote: `Fact number ${index}.` })],
      }).entries;
    }
    expect(entries).toHaveLength(MAX_FINDINGS);
    expect(entries[0].title).toBe(`Finding ${MAX_FINDINGS + 4}`);
    const removed = removeFinding(entries, entries[0].id);
    expect(removed).toHaveLength(MAX_FINDINGS - 1);
    expect(removed.some((entry) => entry.id === entries[0].id)).toBe(false);
  });

  it('saves and loads findings in this browser', () => {
    const entries = [makeFinding()];
    expect(saveFindings(entries)).toBe(true);
    expect(loadFindings()).toEqual(entries);

    memory.failWrites = true;
    expect(saveFindings(entries)).toBe(false);
  });

  it('backs up damaged finding data before resetting it', () => {
    memory.setItem(FINDINGS_KEY, '{broken json');
    expect(loadFindings()).toEqual([]);
    expect(memory.getItem(`${FINDINGS_KEY}.backup`)).toBe('{broken json');

    memory.removeItem(`${FINDINGS_KEY}.backup`);
    memory.setItem(FINDINGS_KEY, '{"not":"an array"}');
    expect(loadFindings()).toEqual([]);
    expect(memory.getItem(`${FINDINGS_KEY}.backup`)).toBe('{"not":"an array"}');
  });

  it('labels finding backups and clears findings with all local data', () => {
    memory.setItem(FINDINGS_KEY, '[]');
    memory.setItem(`${FINDINGS_KEY}.backup`, '[{"old":true}]');
    const backup = getRecoveryBackups().find((item) => item.key === `${FINDINGS_KEY}.backup`);
    expect(backup?.label).toBe('Saved findings');

    expect(clearAllData()).toBe(true);
    expect(memory.getItem(FINDINGS_KEY)).toBeNull();
    expect(memory.getItem(`${FINDINGS_KEY}.backup`)).toBeNull();
  });
});
