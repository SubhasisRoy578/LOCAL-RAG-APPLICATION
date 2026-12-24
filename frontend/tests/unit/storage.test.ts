import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as storage from '@/lib/storage';
import {
  MAX_SEARCH_HISTORY,
  SEARCH_HISTORY_KEY,
  addSearchHistory,
  loadSearchHistory,
  removeSearchHistory,
  sanitizeSearchHistory,
  saveSearchHistory,
  type NewSearchHistoryEntry,
} from '@/lib/searchHistory';
import {
  LocalStorageError,
  MEMORY_ERROR_MESSAGE,
  STORAGE_QUOTA_MESSAGE,
  describeStorageError,
  isMemoryError,
  isQuotaExceededError,
  isStorageUnavailableError,
  toLocalStorageError,
} from '@/lib/storageErrors';
import {
  computeStorageUsage,
  embeddingStorageBytes,
  estimateBrowserStorage,
  formatStorageSize,
  getLocalStorageUsageBytes,
  hasEnoughStorageFor,
  jsonStorageBytes,
  utf8Bytes,
} from '@/lib/storageUsage';
import {
  MODEL_CACHE_NAME,
  analyzeModelFiles,
  deleteModelCache,
  getModelCacheStatus,
  modelFileUrl,
  modelFileName,
  modelStateLabel,
} from '@/lib/modelStatus';
import {
  clearAllContent,
  deleteDocumentContent,
  deleteEmbeddingsNotIn,
  getAllDocumentTexts,
  getChunkEmbeddings,
  getDocumentContent,
  getSearchContent,
  getStorageBreakdown,
  renameDocumentContent,
  replaceDocumentContent,
  replaceDocumentEmbeddings,
  saveChunkEmbeddings,
  saveDocumentContent,
} from '@/lib/db';
import type {
  ChunkEmbedding,
  DocumentFile,
  DocumentText,
  Settings,
  TextChunk,
  Workspace,
} from '@/types';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  failWrites = false;
  failReads = false;

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    if (this.failReads) throw new Error('storage read failed');
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }

  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.failWrites) {
      const error = new Error('quota');
      error.name = 'QuotaExceededError';
      throw error;
    }
    this.map.set(key, String(value));
  }
}

let memory: MemoryStorage;

beforeEach(async () => {
  memory = new MemoryStorage();
  vi.stubGlobal('localStorage', memory);
  await clearAllContent();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const workspace: Workspace = {
  id: 'w1',
  name: 'Work',
  description: 'Work notes',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const documentFile: DocumentFile = {
  id: 'd1',
  name: 'guide.txt',
  kind: 'txt',
  size: 100,
  workspaceId: 'w1',
  addedAt: '2026-01-01T00:00:00.000Z',
  status: 'ready',
};

function makeText(documentId: string, text = 'Hello world'): DocumentText {
  return {
    documentId,
    documentName: `${documentId}.txt`,
    text,
    pages: [text],
    extractedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeChunk(documentId: string, index: number, text = `chunk ${index}`): TextChunk {
  return {
    id: `${documentId}:${index}`,
    documentId,
    documentName: `${documentId}.txt`,
    page: 1,
    index,
    start: 0,
    end: text.length,
    text,
  };
}

function makeEmbedding(documentId: string, chunkIndex: number, values: number[]): ChunkEmbedding {
  return {
    chunkId: `${documentId}:${chunkIndex}`,
    documentId,
    chunkIndex,
    model: 'model',
    dimensions: values.length,
    vector: new Float32Array(values),
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

describe('localStorage metadata', () => {
  it('saves and loads workspaces, documents and settings', () => {
    expect(storage.loadWorkspaces()).toEqual([]);
    expect(storage.loadDocuments()).toEqual([]);
    expect(storage.loadSettings()).toEqual({ defaultWorkspaceId: null });

    expect(storage.saveWorkspaces([workspace])).toBe(true);
    const doc: DocumentFile = {
      ...documentFile,
      error: 'bad file',
      pageCount: 2,
      chunkCount: 3,
      charCount: 400,
      embeddingStatus: 'ready',
      embeddingError: 'none',
      embeddingModel: 'm',
      embeddingDimensions: 384,
      embeddedChunkCount: 3,
      embeddingBackend: 'wasm',
    };
    expect(storage.saveDocuments([doc])).toBe(true);
    expect(storage.saveSettings({ defaultWorkspaceId: ' w1 ' })).toBe(true);

    expect(storage.loadWorkspaces()).toEqual([workspace]);
    expect(storage.loadDocuments()).toEqual([doc]);
    expect(storage.loadSettings()).toEqual({ defaultWorkspaceId: 'w1' });
  });

  it('drops invalid and duplicate records and keeps a backup', () => {
    const raw = JSON.stringify([
      workspace,
      { ...workspace, name: 'Duplicate id' },
      { id: 'missing-name' },
      null,
      'text',
    ]);
    memory.setItem('localrag.workspaces', raw);

    expect(storage.loadWorkspaces()).toEqual([workspace]);
    expect(memory.getItem('localrag.workspaces.backup')).toBe(raw);

    const docsRaw = JSON.stringify([
      { ...documentFile, id: 'a', kind: 'exe', size: 1 },
      { ...documentFile, id: 'b', size: -1 },
      { ...documentFile, id: 'c', size: Number.NaN },
      { ...documentFile, id: 'd', kind: 'pdf', status: 'weird' },
    ]);
    memory.setItem('localrag.documents', docsRaw);
    expect(storage.loadDocuments()).toEqual([
      {
        id: 'd',
        name: 'guide.txt',
        kind: 'pdf',
        size: 100,
        workspaceId: 'w1',
        addedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
    expect(memory.getItem('localrag.documents.backup')).toBe(docsRaw);
  });

  it('truncates long fields and ignores unknown optional fields', () => {
    const raw = JSON.stringify([
      {
        id: 'x'.repeat(300),
        name: `  ${'n'.repeat(300)}  `,
        description: 'd'.repeat(3000),
        createdAt: '2026-01-01',
        updatedAt: '2026-01-02',
        extra: 'drop me',
      },
    ]);
    memory.setItem('localrag.workspaces', raw);
    const [loaded] = storage.loadWorkspaces();
    expect(loaded.id).toHaveLength(200);
    expect(loaded.name).toHaveLength(200);
    expect(loaded.description).toHaveLength(2000);
    expect(loaded.updatedAt).toBe('2026-01-02');
    expect('extra' in loaded).toBe(false);
  });

  it('backs up corrupt JSON and non-array values', () => {
    memory.setItem('localrag.workspaces', '{not json');
    expect(storage.loadWorkspaces()).toEqual([]);
    expect(memory.getItem('localrag.workspaces.backup')).toBe('{not json');

    memory.setItem('localrag.documents', '{"a":1}');
    expect(storage.loadDocuments()).toEqual([]);
    expect(memory.getItem('localrag.documents.backup')).toBe('{"a":1}');
  });

  it('validates settings values', () => {
    memory.setItem('localrag.settings', '"text"');
    expect(storage.loadSettings()).toEqual({ defaultWorkspaceId: null });
    expect(memory.getItem('localrag.settings.backup')).toBe('"text"');

    memory.setItem('localrag.settings', '{"defaultWorkspaceId":5}');
    expect(storage.loadSettings()).toEqual({ defaultWorkspaceId: null });
    expect(memory.getItem('localrag.settings.backup')).toBe('{"defaultWorkspaceId":5}');

    memory.setItem('localrag.settings', '{broken');
    expect(storage.loadSettings()).toEqual({ defaultWorkspaceId: null });
    expect(memory.getItem('localrag.settings.backup')).toBe('{broken');

    memory.setItem('localrag.settings', '{"defaultWorkspaceId":"   "}');
    expect(storage.loadSettings()).toEqual({ defaultWorkspaceId: null });
  });

  it('returns defaults when reads are blocked and false when writes fail', () => {
    memory.failReads = true;
    expect(storage.loadWorkspaces()).toEqual([]);
    expect(storage.loadDocuments()).toEqual([]);
    expect(storage.loadSettings()).toEqual({ defaultWorkspaceId: null });
    memory.failReads = false;

    memory.failWrites = true;
    expect(storage.saveWorkspaces([workspace])).toBe(false);
    expect(storage.saveDocuments([documentFile])).toBe(false);
    expect(storage.saveSettings({ defaultWorkspaceId: null })).toBe(false);
  });

  it('lists and deletes recovery backups', () => {
    memory.setItem('localrag.searchHistory.backup', 'abc');
    memory.setItem('localrag.documents.backup', 'abcd');
    memory.setItem('localrag.other.backup', 'x');
    memory.setItem('other.backup', 'x');

    const backups = storage.getRecoveryBackups();
    expect(backups.map((item) => item.label)).toEqual([
      'Document list',
      'other',
      'Search history',
    ]);
    expect(backups.find((item) => item.key === 'localrag.documents.backup')?.bytes).toBe(4);

    expect(storage.deleteRecoveryBackups()).toBe(true);
    expect(storage.getRecoveryBackups()).toEqual([]);
    expect(memory.getItem('other.backup')).toBe('x');
  });

  it('clears all LocalRAG keys and keeps other keys', () => {
    memory.setItem('localrag.workspaces', '[]');
    memory.setItem('localrag.documents', '[]');
    memory.setItem('localrag.settings', '{}');
    memory.setItem('localrag.searchHistory', '[]');
    memory.setItem('localrag.workspaces.backup', 'x');
    memory.setItem('theme', 'dark');

    expect(storage.clearAllData()).toBe(true);
    expect(memory.getItem('localrag.workspaces')).toBeNull();
    expect(memory.getItem('localrag.searchHistory')).toBeNull();
    expect(memory.getItem('localrag.workspaces.backup')).toBeNull();
    expect(memory.getItem('theme')).toBe('dark');
  });
});

describe('search history', () => {
  const baseInput: NewSearchHistoryEntry = {
    query: '  Alpha beta  ',
    workspaceId: 'w1',
    documentId: 'all',
    fileType: 'all',
    dateFilter: 'all',
    dateFrom: '',
    dateTo: '',
    sort: 'relevance',
    resultCount: 3,
  };

  it('sanitizes stored entries and drops bad values', () => {
    const clean = sanitizeSearchHistory([
      {
        id: '1',
        query: '  alpha ',
        workspaceId: 'w1',
        documentId: 'd1',
        fileType: 'pdf',
        dateFilter: 'custom',
        dateFrom: '2026-01-01',
        dateTo: '2026-02-01',
        sort: 'newest',
        searchedAt: '2026-01-01T00:00:00.000Z',
        resultCount: 2.9,
      },
      { id: '2', query: 'beta', fileType: 'bad', dateFilter: 'bad', sort: 'bad', resultCount: -3 },
      { id: '3', query: 'gamma', dateFilter: 'all', dateFrom: 'drop', dateTo: 'drop' },
      { query: 'no id' },
      { id: 'empty query', query: '   ' },
      null,
    ]);
    expect(clean).toHaveLength(3);
    expect(clean[0]).toMatchObject({
      query: 'alpha',
      fileType: 'pdf',
      dateFilter: 'custom',
      dateFrom: '2026-01-01',
      dateTo: '2026-02-01',
      sort: 'newest',
      resultCount: 2,
    });
    expect(clean[1]).toMatchObject({
      fileType: 'all',
      dateFilter: 'all',
      workspaceId: 'all',
      documentId: 'all',
      sort: 'relevance',
      resultCount: 0,
    });
    expect(clean[2]).toMatchObject({ dateFrom: '', dateTo: '' });
    expect(sanitizeSearchHistory('not an array')).toEqual([]);
  });

  it('adds entries at the top, moves duplicates and caps the list', () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const first = addSearchHistory([], baseInput, now);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      query: 'Alpha beta',
      workspaceId: 'w1',
      searchedAt: '2026-01-01T00:00:00.000Z',
      resultCount: 3,
    });

    const second = addSearchHistory(first, { ...baseInput, query: 'beta' }, now);
    expect(second).toHaveLength(2);
    expect(second[0].query).toBe('beta');

    const deduped = addSearchHistory(second, { ...baseInput, query: 'ALPHA   BETA' }, now);
    expect(deduped).toHaveLength(2);
    expect(deduped[0].query).toBe('ALPHA   BETA');
    expect(deduped[0].searchedAt).toBe('2026-01-01T00:00:00.000Z');

    let history: ReturnType<typeof addSearchHistory> = [];
    for (let index = 0; index < MAX_SEARCH_HISTORY + 5; index += 1) {
      history = addSearchHistory(history, { ...baseInput, query: `query ${index}` }, now);
    }
    expect(history).toHaveLength(MAX_SEARCH_HISTORY);
    expect(history[0].query).toBe(`query ${MAX_SEARCH_HISTORY + 4}`);

    expect(addSearchHistory(history, { ...baseInput, query: '   ' }, now)).toBe(history);
  });

  it('removes entries by id', () => {
    const entries = addSearchHistory(
      addSearchHistory([], baseInput),
      { ...baseInput, query: 'other' },
    );
    const removed = removeSearchHistory(entries, entries[0].id);
    expect(removed).toHaveLength(1);
    expect(removed[0].id).toBe(entries[1].id);
    expect(removeSearchHistory(entries, 'missing')).toHaveLength(2);
  });

  it('saves, loads and backs up damaged history', () => {
    const entries = addSearchHistory([], baseInput);
    saveSearchHistory(entries);
    expect(loadSearchHistory()).toEqual(entries);

    memory.setItem(SEARCH_HISTORY_KEY, '{broken');
    expect(loadSearchHistory()).toEqual([]);
    expect(memory.getItem(`${SEARCH_HISTORY_KEY}.backup`)).toBe('{broken');

    memory.setItem(SEARCH_HISTORY_KEY, '{"not":"array"}');
    expect(loadSearchHistory()).toEqual([]);
    expect(memory.getItem(`${SEARCH_HISTORY_KEY}.backup`)).toBe('{"not":"array"}');

    memory.setItem(SEARCH_HISTORY_KEY, '[]');
    memory.removeItem(`${SEARCH_HISTORY_KEY}.backup`);
    memory.setItem(SEARCH_HISTORY_KEY, '   ');
    expect(loadSearchHistory()).toEqual([]);
    expect(memory.getItem(`${SEARCH_HISTORY_KEY}.backup`)).toBeNull();
  });

  it('ignores storage write errors', () => {
    memory.failWrites = true;
    expect(() => saveSearchHistory(addSearchHistory([], baseInput))).not.toThrow();
  });
});

describe('storage error helpers', () => {
  it('detects quota, memory and unavailable errors', () => {
    const quota = new Error('quota');
    quota.name = 'QuotaExceededError';
    expect(isQuotaExceededError(quota)).toBe(true);
    expect(isQuotaExceededError({ code: 22, name: 'QuotaExceeded' })).toBe(true);
    expect(isQuotaExceededError(new Error('The disk is full'))).toBe(true);
    expect(isQuotaExceededError(new Error('other'))).toBe(false);

    expect(isMemoryError(new RangeError('x'))).toBe(true);
    expect(isMemoryError(new Error('Array buffer allocation failed'))).toBe(true);
    expect(isMemoryError(new Error('normal'))).toBe(false);

    const security = new Error('blocked');
    security.name = 'SecurityError';
    expect(isStorageUnavailableError(security)).toBe(true);
    expect(isStorageUnavailableError(new Error('This browser does not support local storage'))).toBe(
      true,
    );
    expect(isStorageUnavailableError(new Error('normal'))).toBe(false);
  });

  it('maps errors to safe messages', () => {
    const quotaError = toLocalStorageError(new Error('storage full'));
    expect(quotaError).toBeInstanceOf(LocalStorageError);
    expect(quotaError.kind).toBe('quota');
    expect(quotaError.message).toBe(STORAGE_QUOTA_MESSAGE);
    expect(toLocalStorageError(quotaError)).toBe(quotaError);

    expect(toLocalStorageError(new RangeError('big')).kind).toBe('memory');
    expect(toLocalStorageError(new Error('big')).kind).toBe('unknown');
    expect(toLocalStorageError(new Error('big'), 'custom fallback').message).toBe('custom fallback');

    expect(describeStorageError(new RangeError('big'))).toBe(MEMORY_ERROR_MESSAGE);
    expect(describeStorageError(new Error('storage full'))).toBe(STORAGE_QUOTA_MESSAGE);
    expect(describeStorageError(new LocalStorageError('unavailable', 'saved message'))).toBe(
      'saved message',
    );
    expect(describeStorageError('raw', 'fallback text')).toBe('fallback text');
  });
});

describe('storage usage', () => {
  it('measures bytes and computes a breakdown', () => {
    expect(utf8Bytes('abc')).toBe(3);
    expect(utf8Bytes('é')).toBe(2);
    expect(jsonStorageBytes({ a: 1 })).toBe(7);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(jsonStorageBytes(circular)).toBe(0);

    const embedding = makeEmbedding('d1', 0, [0.5, 0.25, 0.1, 0.9]);
    expect(embeddingStorageBytes(embedding)).toBe(
      jsonStorageBytes({
        chunkId: embedding.chunkId,
        documentId: embedding.documentId,
        chunkIndex: embedding.chunkIndex,
        model: embedding.model,
        dimensions: embedding.dimensions,
        createdAt: embedding.createdAt,
      }) + 16,
    );

    const usage = computeStorageUsage({
      texts: [makeText('d1')],
      chunks: [makeChunk('d1', 0)],
      embeddings: [embedding],
      metadataBytes: 10.4,
    });
    expect(usage).toMatchObject({
      textCount: 1,
      chunkCount: 1,
      embeddingCount: 1,
      metadataBytes: 10,
    });
    expect(usage.totalBytes).toBe(
      usage.textBytes + usage.chunkBytes + usage.embeddingBytes + 10,
    );
  });

  it('formats byte sizes', () => {
    expect(formatStorageSize(0)).toBe('0 B');
    expect(formatStorageSize(-1)).toBe('0 B');
    expect(formatStorageSize(Number.NaN)).toBe('0 B');
    expect(formatStorageSize(512)).toBe('512 B');
    expect(formatStorageSize(2048)).toBe('2.0 KB');
    expect(formatStorageSize(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatStorageSize(3 * 1024 * 1024 * 1024)).toBe('3.00 GB');
  });

  it('measures LocalRAG keys in localStorage only', () => {
    memory.setItem('localrag.settings', '{"defaultWorkspaceId":null}');
    memory.setItem('other', 'value');
    expect(getLocalStorageUsageBytes()).toBe(
      utf8Bytes('localrag.settings') + utf8Bytes('{"defaultWorkspaceId":null}'),
    );
  });

  it('uses browser storage estimates when available', async () => {
    vi.stubGlobal('navigator', {});
    expect(await estimateBrowserStorage()).toEqual({
      supported: false,
      usageBytes: null,
      quotaBytes: null,
    });
    expect(await hasEnoughStorageFor(1000)).toBe(true);

    vi.stubGlobal('navigator', {
      storage: { estimate: async () => ({ usage: 100, quota: 10_000 }) },
    });
    expect(await estimateBrowserStorage()).toEqual({
      supported: true,
      usageBytes: 100,
      quotaBytes: 10_000,
    });
    expect(await hasEnoughStorageFor(1000, 500)).toBe(true);
    expect(await hasEnoughStorageFor(10_000, 500)).toBe(false);
    expect(await hasEnoughStorageFor(0)).toBe(true);
    expect(await hasEnoughStorageFor(Number.NaN)).toBe(true);

    vi.stubGlobal('navigator', {
      storage: {
        estimate: async () => {
          throw new Error('estimate failed');
        },
      },
    });
    expect((await estimateBrowserStorage()).supported).toBe(false);
  });
});

describe('IndexedDB document content', () => {
  it('saves and reads text and sorted chunks', async () => {
    const text = makeText('d1');
    await saveDocumentContent(text, [makeChunk('d1', 1), makeChunk('d1', 0)]);
    const result = await getDocumentContent('d1');
    expect(result.text).toEqual(text);
    expect(result.chunks.map((chunk) => chunk.index)).toEqual([0, 1]);
    expect(await getAllDocumentTexts()).toEqual([text]);

    expect(await getDocumentContent('missing')).toEqual({ text: undefined, chunks: [] });
  });

  it('saves embeddings, replaces them and deletes stale ones', async () => {
    await saveChunkEmbeddings([
      makeEmbedding('d1', 0, [0.1, 0.2]),
      makeEmbedding('d1', 1, [0.3, 0.4]),
      makeEmbedding('d2', 0, [0.5, 0.6]),
    ]);
    await saveChunkEmbeddings([makeEmbedding('d1', 0, [0.9, 0.9])]);
    const first = await getChunkEmbeddings('d1');
    expect(first).toHaveLength(2);
    expect(Array.from(first[0].vector)[0]).toBeCloseTo(0.9);
    expect(Array.from(first[0].vector)[1]).toBeCloseTo(0.9);

    await saveChunkEmbeddings([]);

    await deleteEmbeddingsNotIn('d1', new Set(['d1:1']));
    const kept = await getChunkEmbeddings('d1');
    expect(kept.map((item) => item.chunkId)).toEqual(['d1:1']);
    expect(await getChunkEmbeddings('d2')).toHaveLength(1);

    await replaceDocumentEmbeddings('d1', [
      makeEmbedding('d1', 2, [0.7, 0.8]),
      makeEmbedding('d1', 3, [0.6, 0.5]),
    ]);
    const replaced = await getChunkEmbeddings('d1');
    expect(replaced.map((item) => item.chunkId)).toEqual(['d1:2', 'd1:3']);
    expect(await getChunkEmbeddings('d2')).toHaveLength(1);
  });

  it('reads all search content for local search', async () => {
    await saveDocumentContent(makeText('d1'), [makeChunk('d1', 0), makeChunk('d1', 1)]);
    await saveChunkEmbeddings([makeEmbedding('d1', 0, [0.1, 0.2])]);
    const content = await getSearchContent();
    expect(content.chunks).toHaveLength(2);
    expect(content.embeddings).toHaveLength(1);
  });

  it('replaces content and removes old chunks and embeddings', async () => {
    await saveDocumentContent(makeText('d1', 'Old text'), [
      makeChunk('d1', 0, 'Old text'),
      makeChunk('d1', 1, 'Old more'),
    ]);
    await saveChunkEmbeddings([makeEmbedding('d1', 0, [0.1, 0.2])]);

    const newText = makeText('d1', 'New text');
    await replaceDocumentContent(newText, [makeChunk('d1', 0, 'New text')]);
    const result = await getDocumentContent('d1');
    expect(result.text).toEqual(newText);
    expect(result.chunks.map((chunk) => chunk.text)).toEqual(['New text']);
    expect(await getSearchContent()).toEqual({
      chunks: [makeChunk('d1', 0, 'New text')],
      embeddings: [],
    });
  });

  it('renames the document name on saved text and chunks', async () => {
    await saveDocumentContent(makeText('d1'), [makeChunk('d1', 0)]);
    await renameDocumentContent('d1', 'renamed.txt');
    const result = await getDocumentContent('d1');
    expect(result.text?.documentName).toBe('renamed.txt');
    expect(result.chunks[0].documentName).toBe('renamed.txt');

    await expect(renameDocumentContent('missing', 'x.txt')).resolves.toBeUndefined();
  });

  it('deletes one document without touching others', async () => {
    await saveDocumentContent(makeText('d1'), [makeChunk('d1', 0)]);
    await saveDocumentContent(makeText('d2'), [makeChunk('d2', 0)]);
    await saveChunkEmbeddings([
      makeEmbedding('d1', 0, [0.1, 0.2]),
      makeEmbedding('d2', 0, [0.3, 0.4]),
    ]);

    await deleteDocumentContent('d1');
    expect(await getDocumentContent('d1')).toEqual({ text: undefined, chunks: [] });
    expect((await getDocumentContent('d2')).chunks).toHaveLength(1);
    expect(await getChunkEmbeddings('d1')).toEqual([]);
    expect(await getChunkEmbeddings('d2')).toHaveLength(1);

    await deleteDocumentContent('missing');
  });

  it('clears all content and reports storage breakdown', async () => {
    await clearAllContent();
    expect(await getStorageBreakdown()).toMatchObject({
      textCount: 0,
      chunkCount: 0,
      embeddingCount: 0,
      totalBytes: 0,
    });

    await saveDocumentContent(makeText('d1'), [makeChunk('d1', 0)]);
    await saveChunkEmbeddings([makeEmbedding('d1', 0, [0.1, 0.2])]);
    const breakdown = await getStorageBreakdown();
    expect(breakdown).toMatchObject({ textCount: 1, chunkCount: 1, embeddingCount: 1 });
    expect(breakdown.textBytes).toBeGreaterThan(0);
    expect(breakdown.chunkBytes).toBeGreaterThan(0);
    expect(breakdown.embeddingBytes).toBeGreaterThan(0);
    expect(breakdown.totalBytes).toBe(
      breakdown.textBytes + breakdown.chunkBytes + breakdown.embeddingBytes,
    );

    await clearAllContent();
    expect(await getSearchContent()).toEqual({ chunks: [], embeddings: [] });
  });

  it('filters malformed records read from the database', async () => {
    await saveDocumentContent(makeText('d1'), [makeChunk('d1', 0)]);
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('localrag');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction(
          ['documentText', 'documentChunks', 'chunkEmbeddings'],
          'readwrite',
        );
        tx.objectStore('documentText').put({ documentId: 'd1', broken: true });
        tx.objectStore('documentChunks').put({
          id: 'd1:9',
          documentId: 'd1',
          text: 5,
        });
        tx.objectStore('chunkEmbeddings').put({
          chunkId: 'd1:0',
          documentId: 'd1',
          model: 'm',
          chunkIndex: 0,
          dimensions: 3,
          vector: new Float32Array([1, 2]),
          createdAt: '2026-01-01',
        });
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });

    const content = await getDocumentContent('d1');
    expect(content.text).toBeUndefined();
    expect(content.chunks.map((chunk) => chunk.id)).toEqual(['d1:0']);
    const searchContent = await getSearchContent();
    expect(searchContent.chunks.map((chunk) => chunk.id)).toEqual(['d1:0']);
    expect(searchContent.embeddings).toEqual([]);
  });
});

describe('model cache status', () => {
  const modelId = 'org/model';
  const requests = [
    { url: modelFileUrl(modelId, 'config.json') },
    { url: modelFileUrl(modelId, 'tokenizer.json') },
    { url: modelFileUrl(modelId, 'tokenizer_config.json') },
    { url: modelFileUrl(modelId, 'onnx/model.onnx') },
  ];

  function installCaches(cache: Partial<Cache> | null) {
    vi.stubGlobal('caches', {
      open: async () => cache,
      delete: async (name: string) => name === MODEL_CACHE_NAME,
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds and parses model URLs', () => {
    expect(modelFileUrl(modelId, 'config.json')).toBe(
      'https://huggingface.co/org/model/resolve/main/config.json',
    );
    expect(
      modelFileName(modelId, 'https://huggingface.co/org/model/resolve/main/onnx/model.onnx'),
    ).toBe('onnx/model.onnx');
    expect(
      modelFileName(modelId, 'https://huggingface.co/org/model/resolve/main/config.json'),
    ).toBe('config.json');
    expect(modelFileName(modelId, 'https://example.com/org/model/resolve/main/x')).toBeNull();
    expect(modelFileName(modelId, 'https://huggingface.co/org/model/resolve/')).toBeNull();
  });

  it('analyzes cached files into states', () => {
    expect(analyzeModelFiles([], modelId)).toEqual({
      state: 'missing',
      cachedFiles: [],
      missingFiles: [
        'config.json',
        'tokenizer.json',
        'tokenizer_config.json',
        'ONNX model weights',
      ],
    });
    expect(analyzeModelFiles(requests.slice(0, 2).map((item) => item.url), modelId)).toEqual({
      state: 'partial',
      cachedFiles: ['config.json', 'tokenizer.json'],
      missingFiles: ['tokenizer_config.json', 'ONNX model weights'],
    });
    expect(analyzeModelFiles(requests.map((item) => item.url), modelId)).toEqual({
      state: 'downloaded',
      cachedFiles: [
        'config.json',
        'onnx/model.onnx',
        'tokenizer.json',
        'tokenizer_config.json',
      ],
      missingFiles: [],
    });
  });

  it('reports unsupported when caches are not available', async () => {
    vi.stubGlobal('caches', undefined);
    const status = await getModelCacheStatus(modelId, 'Model');
    expect(status).toMatchObject({
      modelId,
      modelName: 'Model',
      state: 'unsupported',
      cachedFiles: [],
      bytes: 0,
    });
    expect(status.missingFiles).toContain('ONNX model weights');
    expect(await deleteModelCache()).toEqual({
      ok: false,
      error: 'This browser does not give access to the model cache.',
    });
    expect(modelStateLabel('unsupported')).toBe('Not available in this browser');
  });

  it('reads cached files and content lengths', async () => {
    installCaches({
      keys: async () => requests as unknown as Request[],
      match: async () => ({ headers: { get: () => '1000' } }) as unknown as Response,
    });
    const status = await getModelCacheStatus(modelId, 'Model');
    expect(status.state).toBe('downloaded');
    expect(status.cachedFiles).toContain('onnx/model.onnx');
    expect(status.bytes).toBe(4000);
    expect(new Date(status.checkedAt).toString()).not.toBe('Invalid Date');
    expect(await deleteModelCache()).toEqual({ ok: true });
  });

  it('returns unsupported when the cache cannot be opened or read', async () => {
    installCaches(null);
    expect((await getModelCacheStatus(modelId, 'Model')).state).toBe('unsupported');

    vi.stubGlobal('caches', {
      open: async () => ({
        keys: async () => {
          throw new Error('denied');
        },
      }),
      delete: async () => {
        throw new Error('denied');
      },
    });
    await expect(getModelCacheStatus(modelId, 'Model')).resolves.toMatchObject({
      state: 'unsupported',
      cachedFiles: [],
    });
    expect(await deleteModelCache()).toEqual({
      ok: false,
      error: 'The downloaded model files could not be removed from this browser. Try again.',
    });
  });

  it('returns model state labels', () => {
    expect(modelStateLabel('downloaded')).toBe('Saved for offline use');
    expect(modelStateLabel('partial')).toBe('Download incomplete');
    expect(modelStateLabel('missing')).toBe('Not downloaded');
  });
});

const settings: Settings = { defaultWorkspaceId: null };
void settings;
