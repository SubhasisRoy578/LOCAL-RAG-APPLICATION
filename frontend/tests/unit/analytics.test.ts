import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractDocument } from '@/lib/extract';
import {
  clearAllContent,
  getAnalyticsContentSummary,
  getStorageBreakdown,
  saveChunkEmbeddings,
  saveDocumentContent,
} from '@/lib/db';
import {
  ANALYTICS_KEY,
  MAX_ANALYTICS_EVENTS,
  analyticsFileName,
  buildAnalyticsCsv,
  buildAnalyticsJson,
  buildAnalyticsReport,
  clearAnalyticsEvents,
  loadAnalyticsEvents,
  recordAnalyticsEvent,
  sanitizeAnalyticsEvents,
  saveAnalyticsEvents,
  type AnalyticsInput,
} from '@/lib/analytics';
import { saveSearchHistory } from '@/lib/searchHistory';
import {
  clearAllData,
  getRecoveryBackups,
  saveDocuments,
  saveWorkspaces,
} from '@/lib/storage';
import { getLocalStorageUsageBytes } from '@/lib/storageUsage';
import type {
  ChunkEmbedding,
  DocumentFile,
  DocumentText,
  FileKind,
  SearchHistoryEntry,
  TextChunk,
  Workspace,
} from '@/types';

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
    return this.map.has(key) ? (this.map.get(key) as string) : null;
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

const FIXTURE_DIR = path.resolve(process.cwd(), 'tests/fixtures');
let memory: MemoryStorage;

beforeEach(async () => {
  memory = new MemoryStorage();
  vi.stubGlobal('localStorage', memory);
  await clearAllContent();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const workspaceOne: Workspace = {
  id: 'w1',
  name: 'Work, Notes',
  description: 'Work notes',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const workspaceTwo: Workspace = {
  id: 'w2',
  name: 'Personal',
  description: '',
  createdAt: '2026-01-02T00:00:00.000Z',
};

function fixtureText(name: string): string {
  return fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8');
}

async function storeText(
  id: string,
  name: string,
  kind: FileKind,
  workspaceId: string,
  content: string,
): Promise<{ document: DocumentFile; text: DocumentText; chunks: TextChunk[] }> {
  const mimeType =
    kind === 'md' ? 'text/markdown' : kind === 'txt' ? 'text/plain' : 'application/pdf';
  const file = new File([content], name, { type: mimeType });
  const extracted = await extractDocument(file, kind);
  const document: DocumentFile = {
    id,
    name,
    kind,
    size: file.size,
    workspaceId,
    addedAt: '2026-01-01T00:00:00.000Z',
    status: 'ready',
    pageCount: extracted.pageCount,
    chunkCount: extracted.chunks.length,
    charCount: extracted.charCount,
  };
  const chunks: TextChunk[] = extracted.chunks.map((chunk) => ({
    id: `${id}:${chunk.index}`,
    documentId: id,
    documentName: name,
    page: chunk.page,
    index: chunk.index,
    start: chunk.start,
    end: chunk.end,
    text: chunk.text,
  }));
  const text: DocumentText = {
    documentId: id,
    documentName: name,
    text: extracted.text,
    pages: extracted.pages,
    extractedAt: document.addedAt,
  };
  await saveDocumentContent(text, chunks);
  return { document, text, chunks };
}

function makeEmbeddings(chunks: TextChunk[], seed: number): ChunkEmbedding[] {
  return chunks.map((chunk, position) => ({
    chunkId: chunk.id,
    documentId: chunk.documentId,
    chunkIndex: chunk.index,
    model: 'test-model',
    dimensions: 4,
    vector: new Float32Array([seed, position + 1, chunk.index + 0.5, 0.125]),
    createdAt: '2026-01-01T00:00:00.000Z',
  }));
}

function historyEntry(
  id: string,
  query: string,
  searchedAt: string,
  resultCount: number,
): SearchHistoryEntry {
  return {
    id,
    query,
    workspaceId: 'all',
    documentId: 'all',
    fileType: 'all',
    dateFilter: 'all',
    dateFrom: '',
    dateTo: '',
    sort: 'relevance',
    searchedAt,
    resultCount,
  };
}

interface SeededAnalytics {
  api: Awaited<ReturnType<typeof storeText>>;
  combined: Awaited<ReturnType<typeof storeText>>;
  billing: Awaited<ReturnType<typeof storeText>>;
  failedDocument: DocumentFile;
}

async function seedRealData(): Promise<SeededAnalytics> {
  const api = await storeText('doc-api', 'api-guide.txt', 'txt', 'w1', fixtureText('api-guide.txt'));
  const combinedContent = [
    fixtureText('api-guide.txt'),
    fixtureText('security-overview.md'),
    fixtureText('billing-policy.md'),
    fixtureText('api-guide.txt'),
    fixtureText('security-overview.md'),
    fixtureText('billing-policy.md'),
  ].join('\n\n');
  const combined = await storeText(
    'doc-combined',
    'combined-notes.txt',
    'txt',
    'w1',
    combinedContent,
  );
  const billing = await storeText(
    'doc-billing',
    'billing-policy.md',
    'md',
    'w2',
    fixtureText('billing-policy.md'),
  );
  const failedDocument: DocumentFile = {
    id: 'doc-failed',
    name: 'scan.pdf',
    kind: 'pdf',
    size: 1000,
    workspaceId: 'w1',
    addedAt: '2026-01-02T00:00:00.000Z',
    status: 'error',
    error: 'The text could not be extracted.',
  };

  await saveChunkEmbeddings([
    ...makeEmbeddings(api.chunks, 0.25),
    ...makeEmbeddings([combined.chunks[0]], 0.75),
    {
      chunkId: 'doc-combined:999',
      documentId: 'doc-combined',
      chunkIndex: 999,
      model: 'test-model',
      dimensions: 4,
      vector: new Float32Array([0.9, 0.9, 0.9, 0.9]),
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ]);
  saveWorkspaces([workspaceOne, workspaceTwo]);
  saveDocuments([api.document, combined.document, billing.document, failedDocument]);
  return { api, combined, billing, failedDocument };
}

describe('local analytics event storage', () => {
  it('records valid events and rejects invalid ones', () => {
    const at = new Date('2026-05-09T10:00:00.000Z');
    const search = recordAnalyticsEvent(
      {
        type: 'search',
        query: '  token limit  ',
        durationMs: 120,
        resultCount: 2,
        scope: 'all',
      },
      at,
    );
    expect(search).toEqual({
      type: 'search',
      at: '2026-05-09T10:00:00.000Z',
      query: 'token limit',
      durationMs: 120,
      resultCount: 2,
      scope: 'all',
    });
    const process = recordAnalyticsEvent(
      {
        type: 'document-process',
        durationMs: 480,
        ok: true,
        chunks: 3,
        kind: 'txt',
      },
      at,
    );
    expect(process?.type).toBe('document-process');
    recordAnalyticsEvent(
      { type: 'embedding', durationMs: 1000, ok: false, chunks: 0 },
      at,
    );
    expect(loadAnalyticsEvents()).toHaveLength(3);

    expect(
      recordAnalyticsEvent({
        type: 'search',
        query: 'bad duration',
        durationMs: -1,
        resultCount: 1,
        scope: 'all',
      }),
    ).toBeNull();
    expect(
      recordAnalyticsEvent({
        type: 'search',
        query: '   ',
        durationMs: 10,
        resultCount: 1,
        scope: 'all',
      }),
    ).toBeNull();
    expect(
      recordAnalyticsEvent({
        type: 'embedding',
        durationMs: Number.NaN,
        ok: true,
        chunks: 1,
      }),
    ).toBeNull();
    expect(loadAnalyticsEvents()).toHaveLength(3);
  });

  it('drops broken events, caps the list and backs up damaged data', () => {
    expect(
      sanitizeAnalyticsEvents([
        { type: 'search', at: '2026-05-09T10:00:00.000Z', query: 'ok', durationMs: 1, resultCount: 0, scope: 'workspace' },
        { type: 'search', at: 'not a date', query: 'bad', durationMs: 1, resultCount: 0, scope: 'all' },
        { type: 'search', at: '2026-05-09T10:00:00.000Z', query: 'bad scope', durationMs: 1, resultCount: 0, scope: 'other' },
        { type: 'document-process', at: '2026-05-09T10:00:00.000Z', durationMs: 1, ok: 'yes', chunks: 1, kind: 'txt' },
        { type: 'unknown', at: '2026-05-09T10:00:00.000Z', durationMs: 1 },
        null,
      ]),
    ).toHaveLength(1);

    const events = Array.from({ length: MAX_ANALYTICS_EVENTS + 5 }, (_, index) => ({
      type: 'embedding' as const,
      at: '2026-05-09T10:00:00.000Z',
      durationMs: index,
      ok: true,
      chunks: 1,
    }));
    expect(saveAnalyticsEvents(events)).toBe(true);
    const loaded = loadAnalyticsEvents();
    expect(loaded).toHaveLength(MAX_ANALYTICS_EVENTS);
    expect(loaded[0].durationMs).toBe(5);
    expect(loaded.at(-1)?.durationMs).toBe(MAX_ANALYTICS_EVENTS + 4);

    memory.setItem(ANALYTICS_KEY, '{broken');
    expect(loadAnalyticsEvents()).toEqual([]);
    expect(memory.getItem(`${ANALYTICS_KEY}.backup`)).toBe('{broken');

    memory.removeItem(`${ANALYTICS_KEY}.backup`);
    memory.setItem(ANALYTICS_KEY, '{"not":"an array"}');
    expect(loadAnalyticsEvents()).toEqual([]);
    expect(memory.getItem(`${ANALYTICS_KEY}.backup`)).toBe('{"not":"an array"}');
  });

  it('keeps working when storage writes fail and clears with all local data', () => {
    memory.failWrites = true;
    expect(() =>
      recordAnalyticsEvent({
        type: 'search',
        query: 'blocked',
        durationMs: 5,
        resultCount: 0,
        scope: 'all',
      }),
    ).not.toThrow();
    expect(loadAnalyticsEvents()).toEqual([]);
    memory.failWrites = false;

    recordAnalyticsEvent({
      type: 'embedding',
      durationMs: 20,
      ok: true,
      chunks: 2,
    });
    memory.setItem(`${ANALYTICS_KEY}.backup`, 'old');
    expect(getRecoveryBackups().find((item) => item.key === `${ANALYTICS_KEY}.backup`)?.label).toBe(
      'Analytics activity',
    );
    expect(clearAnalyticsEvents()).toBe(true);
    expect(memory.getItem(ANALYTICS_KEY)).toBeNull();

    memory.setItem(ANALYTICS_KEY, '[]');
    expect(clearAllData()).toBe(true);
    expect(memory.getItem(ANALYTICS_KEY)).toBeNull();
    expect(memory.getItem(`${ANALYTICS_KEY}.backup`)).toBeNull();
  });
});

describe('analytics report from real stored data', () => {
  async function buildSeededReport() {
    const seeded = await seedRealData();
    const now = new Date('2026-05-10T12:00:00.000Z');
    // Search events: two on 9 May, one on 8 May, one on 1 May.
    recordAnalyticsEvent(
      {
        type: 'search',
        query: 'token limit',
        durationMs: 120,
        resultCount: 2,
        scope: 'all',
      },
      new Date('2026-05-09T10:00:00.000Z'),
    );
    recordAnalyticsEvent(
      {
        type: 'search',
        query: 'token limit',
        durationMs: 80,
        resultCount: 1,
        scope: 'workspace',
      },
      new Date('2026-05-09T11:00:00.000Z'),
    );
    recordAnalyticsEvent(
      {
        type: 'search',
        query: 'refund policy',
        durationMs: 60,
        resultCount: 0,
        scope: 'all',
      },
      new Date('2026-05-08T09:00:00.000Z'),
    );
    recordAnalyticsEvent(
      {
        type: 'search',
        query: 'billing refund',
        durationMs: 90,
        resultCount: 3,
        scope: 'document',
      },
      new Date('2026-05-01T09:00:00.000Z'),
    );
    // Processing runs: two successes and one failure.
    recordAnalyticsEvent(
      { type: 'document-process', durationMs: 500, ok: true, chunks: 3, kind: 'txt' },
      new Date('2026-05-09T12:00:00.000Z'),
    );
    recordAnalyticsEvent(
      { type: 'document-process', durationMs: 700, ok: true, chunks: 5, kind: 'md' },
      new Date('2026-05-09T12:05:00.000Z'),
    );
    recordAnalyticsEvent(
      { type: 'document-process', durationMs: 100, ok: false, chunks: 0, kind: 'pdf' },
      new Date('2026-05-09T12:10:00.000Z'),
    );
    // Embedding runs: two successes and one failure.
    recordAnalyticsEvent(
      { type: 'embedding', durationMs: 1000, ok: true, chunks: 4 },
      new Date('2026-05-09T13:00:00.000Z'),
    );
    recordAnalyticsEvent(
      { type: 'embedding', durationMs: 2000, ok: true, chunks: 6 },
      new Date('2026-05-09T13:05:00.000Z'),
    );
    recordAnalyticsEvent(
      { type: 'embedding', durationMs: 500, ok: false, chunks: 0 },
      new Date('2026-05-09T13:10:00.000Z'),
    );

    saveSearchHistory([
      // Same query and time as the second search event: not counted twice.
      historyEntry('h-dup', 'token limit', '2026-05-09T11:00:00.000Z', 1),
      // Saved before activity tracking: added from history.
      historyEntry('h-old', 'security audit', '2026-04-20T08:00:00.000Z', 1),
    ]);

    const events = loadAnalyticsEvents();
    const content = await getAnalyticsContentSummary();
    const metadataBytes = getLocalStorageUsageBytes();
    const input: AnalyticsInput = {
      workspaces: [workspaceOne, workspaceTwo],
      documents: [
        seeded.api.document,
        seeded.combined.document,
        seeded.billing.document,
        seeded.failedDocument,
      ],
      content,
      events,
      searchHistory: [
        historyEntry('h-dup', 'token limit', '2026-05-09T11:00:00.000Z', 1),
        historyEntry('h-old', 'security audit', '2026-04-20T08:00:00.000Z', 1),
      ],
      storage: {
        textBytes: content.textBytes,
        chunkBytes: content.chunkBytes,
        embeddingBytes: content.embeddingBytes,
        metadataBytes,
        browserUsageBytes: 50_000,
        browserQuotaBytes: 200_000,
      },
      now,
    };
    const report = buildAnalyticsReport(input);
    return { seeded, content, metadataBytes, report, now };
  }

  it('measures saved text, chunks and embeddings with valid coverage', async () => {
    const { seeded, content, report } = await buildSeededReport();
    expect(seeded.combined.chunks.length).toBeGreaterThan(1);
    expect(content.chunkCount).toBe(
      seeded.api.chunks.length + seeded.combined.chunks.length + seeded.billing.chunks.length,
    );
    expect(content.textCount).toBe(3);
    expect(content.embeddingCount).toBe(seeded.api.chunks.length + 2);
    expect(content.validEmbeddingCount).toBe(seeded.api.chunks.length + 1);
    expect(content.documents.map((item) => item.documentId)).toEqual([
      'doc-api',
      'doc-billing',
      'doc-combined',
    ]);
    expect(content.embeddingDimensions).toEqual([4]);
    expect(content.embeddingModels).toEqual(['test-model']);

    const breakdown = await getStorageBreakdown();
    expect(content.textBytes).toBe(breakdown.textBytes);
    expect(content.chunkBytes).toBe(breakdown.chunkBytes);
    expect(content.embeddingBytes).toBe(breakdown.embeddingBytes);
    expect(content.textCount).toBe(breakdown.textCount);
    expect(content.chunkCount).toBe(breakdown.chunkCount);
    expect(content.embeddingCount).toBe(breakdown.embeddingCount);

    const valid = seeded.api.chunks.length + 1;
    const totalChunks = content.chunkCount;
    expect(report.summary).toMatchObject({
      workspaces: 2,
      documents: 4,
      savedTexts: 3,
      chunks: totalChunks,
      storedEmbeddings: seeded.api.chunks.length + 2,
      validEmbeddings: valid,
      fileSizeBytes:
        seeded.api.document.size +
        seeded.combined.document.size +
        seeded.billing.document.size +
        seeded.failedDocument.size,
    });
    expect(report.documents.byKind).toEqual({ pdf: 1, txt: 2, md: 1 });
    expect(report.documents.embeddings).toMatchObject({
      storedEmbeddings: seeded.api.chunks.length + 2,
      validEmbeddings: valid,
      chunks: totalChunks,
      documentsEmbedded: 1,
      documentsPartial: 1,
      documentsMissing: 1,
      documentsWithoutChunks: 0,
      dimensions: [4],
      models: ['test-model'],
    });
    expect(report.documents.embeddings.coverageRate).toBeCloseTo(valid / totalChunks);

    const rowsById = new Map(report.documents.rows.map((row) => [row.documentId, row]));
    expect(report.documents.rows).toHaveLength(4);
    expect(rowsById.get('doc-api')).toMatchObject({
      status: 'ready',
      chunks: seeded.api.chunks.length,
      validEmbeddings: seeded.api.chunks.length,
      embeddingCoverage: 1,
    });
    expect(rowsById.get('doc-combined')).toMatchObject({
      status: 'ready',
      chunks: seeded.combined.chunks.length,
      validEmbeddings: 1,
    });
    expect(rowsById.get('doc-combined')?.embeddingCoverage).toBeCloseTo(
      1 / seeded.combined.chunks.length,
    );
    expect(rowsById.get('doc-billing')).toMatchObject({
      status: 'ready',
      validEmbeddings: 0,
      embeddingCoverage: 0,
    });
    expect(rowsById.get('doc-failed')).toMatchObject({
      status: 'error',
      chunks: 0,
      embeddings: 0,
      embeddingCoverage: null,
      workspaceName: 'Work, Notes',
    });
  });

  it('calculates processing rates, workspace rows and chunk measures', async () => {
    const { seeded, content, metadataBytes, report } = await buildSeededReport();
    const processing = report.documents.processing;
    expect(processing).toMatchObject({
      ready: 3,
      failed: 1,
      notProcessed: 0,
      failureReasons: [{ message: 'The text could not be extracted.', count: 1 }],
    });
    expect(processing.successRate).toBeCloseTo(0.75);
    expect(processing.failureRate).toBeCloseTo(0.25);

    const workspaceById = new Map(report.workspaces.rows.map((row) => [row.workspaceId, row]));
    expect(report.workspaces.total).toBe(2);
    expect(report.workspaces.withDocuments).toBe(2);
    expect(report.workspaces.empty).toBe(0);
    expect(workspaceById.get('w1')).toMatchObject({
      workspaceName: 'Work, Notes',
      documentCount: 3,
      readyCount: 2,
      failedCount: 1,
      chunkCount: seeded.api.chunks.length + seeded.combined.chunks.length,
      validEmbeddingCount: seeded.api.chunks.length + 1,
    });
    expect(workspaceById.get('w2')).toMatchObject({
      workspaceName: 'Personal',
      documentCount: 1,
      readyCount: 1,
      failedCount: 0,
      chunkCount: seeded.billing.chunks.length,
      validEmbeddingCount: 0,
    });

    const allChunks = [...seeded.api.chunks, ...seeded.combined.chunks, ...seeded.billing.chunks];
    const allTexts = allChunks.map((chunk) => chunk.text);
    const totalCharacters = allTexts.reduce((sum, text) => sum + text.length, 0);
    expect(report.chunks).toMatchObject({
      total: allChunks.length,
      characters: totalCharacters,
      smallestCharacters: Math.min(...allTexts.map((text) => text.length)),
      largestCharacters: Math.max(...allTexts.map((text) => text.length)),
      documentsWithChunks: 3,
      savedTexts: 3,
    });
    expect(report.chunks.averageCharacters).toBeCloseTo(totalCharacters / allChunks.length);
    expect(report.chunks.averageChunksPerDocument).toBeCloseTo(allChunks.length / 3);

    const storage = report.storage;
    expect(storage).toMatchObject({
      textBytes: content.textBytes,
      chunkBytes: content.chunkBytes,
      embeddingBytes: content.embeddingBytes,
      metadataBytes,
      totalBytes:
        content.textBytes + content.chunkBytes + content.embeddingBytes + metadataBytes,
      browserUsageBytes: 50_000,
      browserQuotaBytes: 200_000,
      browserFreeBytes: 150_000,
    });
    const shareTotal = storage.composition.reduce((sum, item) => sum + item.share, 0);
    expect(shareTotal).toBeCloseTo(1);
    expect(report.summary.totalStorageBytes).toBe(storage.totalBytes);
  });

  it('tracks search activity, top queries and frequent topics without double counts', async () => {
    const { report } = await buildSeededReport();
    const search = report.search;
    expect(search.totalSearches).toBe(5);
    expect(search.last7Days).toBe(3);
    expect(search.averageResultCount).toBeCloseTo(1.4);
    expect(search.averageDurationMs).toBeCloseTo(87.5);
    expect(search.zeroResultCount).toBe(1);
    expect(search.zeroResultRate).toBeCloseTo(0.2);

    expect(search.activityByDay).toHaveLength(14);
    expect(search.activityByDay[0].date).toBe('2026-04-27');
    expect(search.activityByDay.at(-1)?.date).toBe('2026-05-10');
    const dayCounts = new Map(search.activityByDay.map((day) => [day.date, day.count]));
    expect(dayCounts.get('2026-05-09')).toBe(2);
    expect(dayCounts.get('2026-05-08')).toBe(1);
    expect(dayCounts.get('2026-05-01')).toBe(1);
    expect(dayCounts.get('2026-05-10')).toBe(0);
    expect(dayCounts.has('2026-04-20')).toBe(false);

    expect(search.topQueries).toEqual([
      { query: 'token limit', count: 2 },
      { query: 'billing refund', count: 1 },
      { query: 'refund policy', count: 1 },
      { query: 'security audit', count: 1 },
    ]);
    expect(search.topTopics.slice(0, 3)).toEqual([
      { term: 'limit', count: 2 },
      { term: 'refund', count: 2 },
      { term: 'token', count: 2 },
    ]);
    expect(search.topTopics).toHaveLength(7);
    expect(search.topTopics.find((topic) => topic.term === 'security')).toEqual({
      term: 'security',
      count: 1,
    });
    expect(search.recentSearches).toHaveLength(5);
    expect(search.recentSearches[0]).toEqual({
      at: '2026-05-09T11:00:00.000Z',
      query: 'token limit',
      resultCount: 1,
    });
  });

  it('measures indexing timings from recorded runs', async () => {
    const { report } = await buildSeededReport();
    const indexing = report.indexing;
    expect(indexing.processingRuns).toBe(3);
    expect(indexing.processingSuccessRate).toBeCloseTo(2 / 3);
    expect(indexing.processingAverageMs).toBeCloseTo(600);
    expect(indexing.embeddingRuns).toBe(3);
    expect(indexing.embeddingSuccessRate).toBeCloseTo(2 / 3);
    expect(indexing.embeddingAverageMs).toBeCloseTo(1500);
    expect(indexing.embeddingChunksPerSecond).toBeCloseTo(10 / 3);
    expect(indexing.recentRuns).toHaveLength(6);
    expect(indexing.recentRuns[0]).toMatchObject({
      type: 'embedding',
      at: '2026-05-09T13:10:00.000Z',
      ok: false,
      chunks: 0,
      durationMs: 500,
    });
    expect(indexing.recentRuns.at(-1)).toMatchObject({
      type: 'document-process',
      at: '2026-05-09T12:00:00.000Z',
      ok: true,
    });
  });

  it('exports the measured report as CSV and JSON', async () => {
    const { report, now } = await buildSeededReport();
    const csv = buildAnalyticsCsv(report);
    expect(csv.startsWith('section,metric,label,value\n')).toBe(true);
    expect(csv.endsWith('\n')).toBe(true);
    expect(csv).toContain('summary,documents,,4\n');
    expect(csv).toContain('processing,success_rate_percent,,75.00\n');
    expect(csv).toContain('processing,failure_rate_percent,,25.00\n');
    expect(csv).toContain('workspace,documents,"Work, Notes",3\n');
    expect(csv).toContain('search,total_searches,,5\n');
    expect(csv).toContain('search_activity,searches,2026-05-09,2\n');
    expect(csv).toContain('top_query,searches,token limit,2\n');
    expect(csv).toContain('top_topic,searches,refund,2\n');
    expect(csv).toContain('indexing,processing_average_ms,,600\n');
    expect(csv).toContain('indexing,embedding_chunks_per_second,,3.3333\n');

    const json = buildAnalyticsJson(report);
    expect(json.endsWith('\n')).toBe(true);
    const parsed = JSON.parse(json) as Record<string, unknown>;
    expect(parsed.format).toBe('localrag-analytics');
    expect(parsed.version).toBe(1);
    expect(parsed.generatedAt).toBe('2026-05-10T12:00:00.000Z');
    expect(parsed.summary).toEqual(report.summary);
    expect(parsed.search).toEqual(JSON.parse(JSON.stringify(report.search)));
    expect(parsed.indexing).toEqual(JSON.parse(JSON.stringify(report.indexing)));
    expect(parsed.storage).toEqual(JSON.parse(JSON.stringify(report.storage)));

    expect(analyticsFileName('csv', now)).toBe('localrag-analytics-2026-05-10.csv');
    expect(analyticsFileName('json', now)).toBe('localrag-analytics-2026-05-10.json');
  });

  it('reports clear empty values when no data is saved', () => {
    const now = new Date('2026-05-10T12:00:00.000Z');
    const report = buildAnalyticsReport({
      workspaces: [],
      documents: [],
      content: {
        documents: [],
        textCount: 0,
        chunkCount: 0,
        chunkCharacters: 0,
        embeddingCount: 0,
        validEmbeddingCount: 0,
        embeddingDimensions: [],
        embeddingModels: [],
        textBytes: 0,
        chunkBytes: 0,
        embeddingBytes: 0,
      },
      events: [],
      searchHistory: [],
      storage: {
        textBytes: 0,
        chunkBytes: 0,
        embeddingBytes: 0,
        metadataBytes: 0,
        browserUsageBytes: null,
        browserQuotaBytes: null,
      },
      now,
    });
    expect(report.summary).toMatchObject({ documents: 0, workspaces: 0, chunks: 0 });
    expect(report.documents.processing.successRate).toBeNull();
    expect(report.documents.processing.failureRate).toBeNull();
    expect(report.documents.embeddings.coverageRate).toBeNull();
    expect(report.chunks.averageCharacters).toBeNull();
    expect(report.search.totalSearches).toBe(0);
    expect(report.search.averageResultCount).toBeNull();
    expect(report.search.averageDurationMs).toBeNull();
    expect(report.search.activityByDay).toHaveLength(14);
    expect(report.search.activityByDay.every((day) => day.count === 0)).toBe(true);
    expect(report.indexing.processingAverageMs).toBeNull();
    expect(report.indexing.embeddingChunksPerSecond).toBeNull();
    expect(report.storage.browserFreeBytes).toBeNull();
  });
});
