import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractDocument } from '@/lib/extract';
import {
  clearAllContent,
  getChunkEmbeddings,
  getDocumentContent,
  replaceDocumentContent,
  restoreDocumentContents,
  saveChunkEmbeddings,
  saveDocumentContent,
} from '@/lib/db';
import {
  BackupCancelledError,
  BackupError,
  applyBackup,
  createBackupZip,
  findImportConflicts,
  parseBackupZip,
  planRestore,
  type BackupBundle,
  type ConflictStrategy,
} from '@/lib/backup';
import {
  SEARCH_HISTORY_KEY,
  loadSearchHistory,
  saveSearchHistory,
} from '@/lib/searchHistory';
import { loadFindings, saveFindings, type SavedFinding } from '@/lib/findings';
import { loadDocuments, loadSettings, loadWorkspaces, saveDocuments, saveSettings, saveWorkspaces } from '@/lib/storage';
import { createZip, readZip } from '@/lib/zip';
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
const decoder = new TextDecoder();
const encoder = new TextEncoder();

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
  name: 'Work',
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

async function storeFixture(
  id: string,
  name: string,
  workspaceId: string,
): Promise<{ document: DocumentFile; text: DocumentText; chunks: TextChunk[] }> {
  const content = fixtureText(name);
  const kind: FileKind = name.endsWith('.md') ? 'md' : 'txt';
  const file = new File([content], name, {
    type: kind === 'md' ? 'text/markdown' : 'text/plain',
  });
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
  await saveChunkEmbeddings(makeEmbeddings(chunks, 0.25));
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

function makeFinding(): SavedFinding {
  return {
    id: 'finding-1',
    kind: 'summary',
    title: 'Summary of api-guide.txt',
    text: 'The API token limit is 100 requests per minute for every account.',
    citations: [
      {
        chunkId: 'doc-api:0',
        documentId: 'doc-api',
        documentName: 'api-guide.txt',
        page: 1,
        chunkIndex: 0,
        quote: 'The API token limit is 100 requests per minute for every account.',
      },
    ],
    createdAt: '2026-01-03T00:00:00.000Z',
  };
}

function makeHistoryEntry(): SearchHistoryEntry {
  return {
    id: 'search-1',
    query: 'token limit',
    workspaceId: 'w1',
    documentId: 'doc-api',
    fileType: 'all',
    dateFilter: 'all',
    dateFrom: '',
    dateTo: '',
    sort: 'relevance',
    searchedAt: '2026-01-04T00:00:00.000Z',
    resultCount: 2,
  };
}

async function seedFullState() {
  const api = await storeFixture('doc-api', 'api-guide.txt', 'w1');
  const billing = await storeFixture('doc-billing', 'billing-policy.md', 'w2');
  saveWorkspaces([workspaceOne, workspaceTwo]);
  saveDocuments([api.document, billing.document]);
  saveSettings({ defaultWorkspaceId: 'w1' });
  saveFindings([makeFinding()]);
  saveSearchHistory([makeHistoryEntry()]);
  return { api, billing };
}

function rewriteZip(
  bytes: Uint8Array,
  edit: (files: Map<string, Uint8Array>) => void,
): Uint8Array {
  const entries = readZip(bytes);
  const files = new Map(entries.map((entry) => [entry.path, entry.data]));
  edit(files);
  return createZip([...files.entries()].map(([filePath, data]) => ({ path: filePath, data })));
}

function editZipJson(
  bytes: Uint8Array,
  filePath: string,
  mutate: (value: Record<string, unknown>) => void,
): Uint8Array {
  return rewriteZip(bytes, (files) => {
    const raw = files.get(filePath);
    if (!raw) throw new Error(`missing ${filePath}`);
    const parsed = JSON.parse(decoder.decode(raw)) as Record<string, unknown>;
    mutate(parsed);
    files.set(filePath, encoder.encode(JSON.stringify(parsed)));
  });
}

describe('local ZIP reader and writer', () => {
  it('round-trips text and binary files with nested paths', () => {
    const bytes = createZip([
      { path: 'manifest.json', data: encoder.encode('{"ok":true}') },
      { path: 'documents/1/text.json', data: encoder.encode('Quote: “text”') },
      { path: 'documents/1/vectors.bin', data: new Uint8Array([0, 1, 2, 250, 255]) },
    ]);
    const entries = readZip(bytes);
    expect(entries.map((entry) => entry.path)).toEqual([
      'manifest.json',
      'documents/1/text.json',
      'documents/1/vectors.bin',
    ]);
    expect(decoder.decode(entries[0].data)).toBe('{"ok":true}');
    expect(decoder.decode(entries[1].data)).toBe('Quote: “text”');
    expect([...entries[2].data]).toEqual([0, 1, 2, 250, 255]);
  });

  it('rejects damaged files, wrong checksums and unsafe paths', () => {
    const bytes = createZip([{ path: 'a.txt', data: encoder.encode('hello world') }]);
    expect(() => readZip(bytes.slice(0, 12))).toThrow(/not a ZIP archive/);
    expect(() => readZip(new Uint8Array([1, 2, 3, 4]))).toThrow(/not a ZIP archive/);

    const tampered = bytes.slice();
    // Change one data byte so the stored checksum no longer matches.
    // Local header (30 bytes) + file name "a.txt" (5 bytes) = data at 35.
    tampered[35] = tampered[35] ^ 0xff;
    expect(() => readZip(tampered)).toThrow(/checksum/);

    expect(() => createZip([{ path: '../escape.txt', data: encoder.encode('x') }])).toThrow(
      /unsafe file path/,
    );
    expect(() => createZip([{ path: '/abs.txt', data: encoder.encode('x') }])).toThrow(
      /unsafe file path/,
    );
    expect(() =>
      createZip([
        { path: 'same.txt', data: encoder.encode('a') },
        { path: 'same.txt', data: encoder.encode('b') },
      ]),
    ).toThrow(/same path/);
    expect(() => createZip([])).toThrow(/at least one file/);
  });
});

describe('backup export with real stored documents', () => {
  it('exports all records, text, chunks and embeddings and reads them back', async () => {
    const { api, billing } = await seedFullState();
    const bytesStored = await getChunkEmbeddings('doc-api');
    const progress: number[] = [];
    const progressStages: string[] = [];
    const result = await createBackupZip({
      scope: 'full',
      workspaces: loadWorkspaces(),
      documents: loadDocuments(),
      settings: loadSettings(),
      now: new Date('2026-05-06T12:00:00.000Z'),
      onProgress: (update) => {
        progress.push(update.percent);
        progressStages.push(update.stage);
      },
    });

    expect(result.filename).toBe('localrag-backup-2026-05-06.zip');
    expect(result.manifest.scope).toBe('full');
    expect(result.manifest.counts).toMatchObject({
      workspaces: 2,
      documents: 2,
      texts: 2,
      chunks: api.chunks.length + billing.chunks.length,
      embeddings: api.chunks.length + billing.chunks.length,
      findings: 1,
      searchHistory: 1,
    });
    expect(result.manifest.notes).toEqual([]);
    expect(progress.at(-1)).toBe(100);
    expect(progressStages.at(-1)).toBe('Backup ready');

    const entries = readZip(result.bytes);
    const paths = entries.map((entry) => entry.path);
    expect(paths).toContain('manifest.json');
    expect(paths).toContain('workspaces.json');
    expect(paths).toContain('documents.json');
    expect(paths).toContain('settings.json');
    expect(paths).toContain('findings.json');
    expect(paths).toContain('searchHistory.json');
    expect(paths).toContain('documents/1/text.json');
    expect(paths).toContain('documents/2/chunks.json');
    expect(paths).toContain('documents/2/embeddings.json');

    const bundle = parseBackupZip(result.bytes);
    expect(bundle.workspaces).toEqual([workspaceOne, workspaceTwo]);
    expect(bundle.settings).toEqual({ defaultWorkspaceId: 'w1' });
    expect(bundle.findings).toEqual([makeFinding()]);
    expect(bundle.searchHistory).toEqual([makeHistoryEntry()]);
    expect(bundle.documents).toHaveLength(2);

    const apiRecord = bundle.documents.find((item) => item.document.id === 'doc-api')!;
    expect(apiRecord.document).toEqual(api.document);
    expect(apiRecord.text).toEqual(api.text);
    expect(apiRecord.text!.text).toContain('100 requests per minute');
    expect(apiRecord.chunks).toEqual(api.chunks);
    expect(apiRecord.chunks.map((chunk) => chunk.id)).toEqual(api.chunks.map((chunk) => chunk.id));
    expect(apiRecord.embeddings).toHaveLength(bytesStored.length);
    for (let index = 0; index < bytesStored.length; index += 1) {
      expect(apiRecord.embeddings[index].chunkId).toBe(bytesStored[index].chunkId);
      expect(apiRecord.embeddings[index].dimensions).toBe(bytesStored[index].dimensions);
      expect(Array.from(apiRecord.embeddings[index].vector)).toEqual(
        Array.from(bytesStored[index].vector),
      );
    }
  });

  it('exports one workspace or one document without other records', async () => {
    await seedFullState();
    const workspaceBackup = await createBackupZip({
      scope: 'workspace',
      scopeId: 'w1',
      workspaces: loadWorkspaces(),
      documents: loadDocuments(),
      settings: loadSettings(),
    });
    expect(workspaceBackup.filename).toBe('localrag-workspace-work-2026-12-24.zip'.replace('2026-12-24', new Date().toISOString().slice(0, 10)));
    const workspaceBundle = parseBackupZip(workspaceBackup.bytes);
    expect(workspaceBundle.manifest.scope).toBe('workspace');
    expect(workspaceBundle.workspaces).toEqual([workspaceOne]);
    expect(workspaceBundle.documents.map((item) => item.document.id)).toEqual(['doc-api']);
    expect(workspaceBundle.settings).toBeNull();
    expect(workspaceBundle.findings).toEqual([]);
    expect(workspaceBundle.searchHistory).toEqual([]);

    const documentBackup = await createBackupZip({
      scope: 'document',
      scopeId: 'doc-billing',
      workspaces: loadWorkspaces(),
      documents: loadDocuments(),
      settings: loadSettings(),
    });
    const documentBundle = parseBackupZip(documentBackup.bytes);
    expect(documentBundle.manifest.scope).toBe('document');
    expect(documentBundle.workspaces).toEqual([workspaceTwo]);
    expect(documentBundle.documents.map((item) => item.document.id)).toEqual(['doc-billing']);
    expect(documentBundle.documents[0].text!.text).toContain('Refunds');
    expect(documentBundle.documents[0].chunks.length).toBeGreaterThan(0);
    expect(documentBundle.documents[0].embeddings.length).toBe(
      documentBundle.documents[0].chunks.length,
    );

    await expect(
      createBackupZip({
        scope: 'workspace',
        scopeId: 'missing',
        workspaces: loadWorkspaces(),
        documents: loadDocuments(),
      }),
    ).rejects.toThrow(/workspace for this backup was not found/);
    await expect(
      createBackupZip({
        scope: 'document',
        scopeId: 'missing',
        workspaces: loadWorkspaces(),
        documents: loadDocuments(),
      }),
    ).rejects.toThrow(/document for this backup was not found/);
  });

  it('stops on incomplete or damaged records instead of exporting them silently', async () => {
    const api = await storeFixture('doc-api', 'api-guide.txt', 'w1');
    saveWorkspaces([workspaceOne]);
    const brokenDocument: DocumentFile = { ...api.document, chunkCount: api.chunks.length + 3 };
    saveDocuments([brokenDocument]);
    await expect(
      createBackupZip({
        scope: 'full',
        workspaces: loadWorkspaces(),
        documents: loadDocuments(),
      }),
    ).rejects.toThrow(/Cannot export .*api-guide\.txt.*reports .* chunks, but/);

    saveDocuments([api.document]);
    await replaceDocumentContent(
      {
        documentId: 'doc-api',
        documentName: 'api-guide.txt',
        text: 'Text without chunks',
        pages: ['Text without chunks'],
        extractedAt: '2026-01-01T00:00:00.000Z',
      },
      [],
    );
    await expect(
      createBackupZip({
        scope: 'full',
        workspaces: loadWorkspaces(),
        documents: loadDocuments(),
      }),
    ).rejects.toThrow(/has saved text but no saved chunks/);

    // A failed document without content is exported as details only, with a clear note.
    await clearAllContent();
    const failedDocument: DocumentFile = {
      id: 'doc-failed',
      name: 'scan.pdf',
      kind: 'pdf',
      size: 42,
      workspaceId: 'w1',
      addedAt: '2026-01-01T00:00:00.000Z',
      status: 'error',
      error: 'The text could not be extracted.',
    };
    saveDocuments([failedDocument]);
    const result = await createBackupZip({
      scope: 'document',
      scopeId: 'doc-failed',
      workspaces: loadWorkspaces(),
      documents: loadDocuments(),
    });
    expect(result.manifest.notes).toHaveLength(1);
    expect(result.manifest.notes[0]).toContain('no saved text or chunks');
    const bundle = parseBackupZip(result.bytes);
    expect(bundle.documents[0].document).toEqual(failedDocument);
    expect(bundle.documents[0].text).toBeNull();
    expect(bundle.documents[0].chunks).toEqual([]);
  });

  it('stops when the user cancels an export', async () => {
    await seedFullState();
    const controller = new AbortController();
    controller.abort();
    await expect(
      createBackupZip({
        scope: 'full',
        workspaces: loadWorkspaces(),
        documents: loadDocuments(),
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(BackupCancelledError);
  });
});

describe('backup validation', () => {
  async function validBackupBytes(): Promise<Uint8Array> {
    await seedFullState();
    const result = await createBackupZip({
      scope: 'full',
      workspaces: loadWorkspaces(),
      documents: loadDocuments(),
      settings: loadSettings(),
    });
    return result.bytes;
  }

  it('rejects files that are not LocalRAG backups with clear messages', async () => {
    expect(() => parseBackupZip(new Uint8Array([1, 2, 3]))).toThrow(BackupError);
    const plainZip = createZip([{ path: 'notes.txt', data: encoder.encode('hello') }]);
    expect(() => parseBackupZip(plainZip)).toThrow(/not a LocalRAG backup/);

    const bytes = await validBackupBytes();
    expect(() => parseBackupZip(bytes.slice(0, bytes.length - 60))).toThrow(BackupError);
  });

  it('rejects a backup from a newer app version or with a changed format', async () => {
    const bytes = await validBackupBytes();
    const newer = editZipJson(bytes, 'manifest.json', (manifest) => {
      manifest.version = 2;
    });
    expect(() => parseBackupZip(newer)).toThrow(/newer version of LocalRAG/);
    const wrongFormat = editZipJson(bytes, 'manifest.json', (manifest) => {
      manifest.format = 'other-format';
    });
    expect(() => parseBackupZip(wrongFormat)).toThrow(/not a LocalRAG backup/);
  });

  it('rejects missing or edited records', async () => {
    const bytes = await validBackupBytes();
    const missingText = rewriteZip(bytes, (files) => {
      files.delete('documents/1/chunks.json');
    });
    expect(() => parseBackupZip(missingText)).toThrow(/incomplete/);

    const badChunkOwner = editZipJson(bytes, 'documents/1/chunks.json', (chunks) => {
      (chunks as unknown as TextChunk[])[0].documentId = 'other-document';
    });
    expect(() => parseBackupZip(badChunkOwner)).toThrow(/belongs to another document/);

    const badCounts = editZipJson(bytes, 'manifest.json', (manifest) => {
      (manifest.counts as Record<string, number>).chunks += 5;
    });
    expect(() => parseBackupZip(badCounts)).toThrow(/does not match the saved records/);

    const badEmbeddings = editZipJson(bytes, 'documents/1/embeddings.json', (file) => {
      const entries = file.entries as Array<Record<string, unknown>>;
      entries[0].dimensions = 9;
    });
    expect(() => parseBackupZip(badEmbeddings)).toThrow(/vector size/);

    const badJson = rewriteZip(bytes, (files) => {
      files.set('documents/1/text.json', encoder.encode('{broken'));
    });
    expect(() => parseBackupZip(badJson)).toThrow(/not valid JSON/);

    const badFindings = editZipJson(bytes, 'findings.json', (findings) => {
      (findings as unknown as Array<Record<string, unknown>>).push({ id: 'broken' });
    });
    expect(() => parseBackupZip(badFindings)).toThrow(/invalid saved findings/);

    const badSettings = editZipJson(bytes, 'settings.json', (settings) => {
      settings.defaultWorkspaceId = 7;
    });
    expect(() => parseBackupZip(badSettings)).toThrow(/saved settings are not valid/);

    const badHistory = editZipJson(bytes, 'searchHistory.json', (file) => {
      (file as unknown as unknown[]).push({ id: 'missing-query' });
    });
    expect(() => parseBackupZip(badHistory)).toThrow(/invalid search history/);
  });
});

describe('restore, duplicate handling and data integrity', () => {
  it('restores a full backup into an empty browser and keeps all records equal', async () => {
    const { api, billing } = await seedFullState();
    const exported = await createBackupZip({
      scope: 'full',
      workspaces: loadWorkspaces(),
      documents: loadDocuments(),
      settings: loadSettings(),
    });
    const bundle = parseBackupZip(exported.bytes);

    await clearAllContent();
    memory.clear();
    expect(loadDocuments()).toEqual([]);
    expect(loadWorkspaces()).toEqual([]);

    const progress: number[] = [];
    const outcome = await applyBackup(bundle, 'skip', {
      onProgress: (update) => progress.push(update.percent),
    });
    expect(outcome).toMatchObject({
      workspacesAdded: 2,
      workspacesReplaced: 0,
      workspacesSkipped: 0,
      documentsAdded: 2,
      documentsReplaced: 0,
      documentsSkipped: 0,
      textsRestored: 2,
      chunksRestored: api.chunks.length + billing.chunks.length,
      embeddingsRestored: api.chunks.length + billing.chunks.length,
      findingsAdded: 1,
      searchesAdded: 1,
    });
    expect(progress.at(-1)).toBe(100);

    expect(loadWorkspaces()).toEqual([workspaceOne, workspaceTwo]);
    expect(loadDocuments()).toEqual([api.document, billing.document]);
    expect(loadSettings()).toEqual({ defaultWorkspaceId: 'w1' });
    expect(loadFindings()).toEqual([makeFinding()]);
    expect(loadSearchHistory()).toEqual([makeHistoryEntry()]);

    const restoredApi = await getDocumentContent('doc-api');
    expect(restoredApi.text).toEqual(api.text);
    expect(restoredApi.chunks).toEqual(api.chunks);
    const restoredEmbeddings = await getChunkEmbeddings('doc-api');
    expect(restoredEmbeddings).toHaveLength(api.chunks.length);
    for (const embedding of restoredEmbeddings) {
      expect(embedding.documentId).toBe('doc-api');
      expect(Array.from(embedding.vector)).toEqual([0.25, embedding.chunkIndex + 1, embedding.chunkIndex + 0.5, 0.125]);
    }
  });

  async function seedChangedLocalState(api: Awaited<ReturnType<typeof storeFixture>>) {
    // Change the local workspace name and replace the local document content.
    saveWorkspaces([{ ...workspaceOne, name: 'Local Work' }]);
    const localText: DocumentText = {
      documentId: 'doc-api',
      documentName: 'api-guide.txt',
      text: 'Local text only.',
      pages: ['Local text only.'],
      extractedAt: '2026-02-01T00:00:00.000Z',
    };
    const localChunks: TextChunk[] = [
      {
        id: 'doc-api:0',
        documentId: 'doc-api',
        documentName: 'api-guide.txt',
        page: 1,
        index: 0,
        start: 0,
        end: 16,
        text: 'Local text only.',
      },
    ];
    await replaceDocumentContent(localText, localChunks);
    saveDocuments([
      {
        ...api.document,
        chunkCount: 1,
        pageCount: 1,
        charCount: 16,
        embeddingStatus: undefined,
        embeddedChunkCount: undefined,
      },
    ]);
    return { localText, localChunks };
  }

  it('keeps current items on skip and adds nothing twice', async () => {
    const api = await storeFixture('doc-api', 'api-guide.txt', 'w1');
    saveWorkspaces([workspaceOne]);
    saveDocuments([api.document]);
    saveSettings({ defaultWorkspaceId: null });
    const exported = await createBackupZip({
      scope: 'workspace',
      scopeId: 'w1',
      workspaces: loadWorkspaces(),
      documents: loadDocuments(),
    });
    const bundle = parseBackupZip(exported.bytes);
    await seedChangedLocalState(api);

    const conflicts = findImportConflicts(bundle, loadWorkspaces(), loadDocuments());
    expect(conflicts).toEqual({ workspaceIds: ['w1'], documentIds: ['doc-api'] });

    const outcome = await applyBackup(bundle, 'skip');
    expect(outcome).toMatchObject({
      workspacesSkipped: 1,
      documentsSkipped: 1,
      workspacesAdded: 0,
      documentsAdded: 0,
      chunksRestored: 0,
    });
    expect(loadWorkspaces()).toEqual([{ ...workspaceOne, name: 'Local Work' }]);
    expect(loadDocuments()).toEqual([
      { ...api.document, chunkCount: 1, pageCount: 1, charCount: 16 },
    ]);
    const content = await getDocumentContent('doc-api');
    expect(content.text!.text).toBe('Local text only.');
    expect(content.chunks).toHaveLength(1);
    expect(await getChunkEmbeddings('doc-api')).toEqual([]);

    // Restoring the same backup again with skip changes nothing.
    const second = await applyBackup(bundle, 'skip');
    expect(second.documentsSkipped).toBe(1);
    expect(loadDocuments()).toHaveLength(1);
  });

  it('replaces existing records only when replace is chosen', async () => {
    const api = await storeFixture('doc-api', 'api-guide.txt', 'w1');
    saveWorkspaces([workspaceOne]);
    saveDocuments([api.document]);
    const exported = await createBackupZip({
      scope: 'workspace',
      scopeId: 'w1',
      workspaces: loadWorkspaces(),
      documents: loadDocuments(),
    });
    const bundle = parseBackupZip(exported.bytes);
    await seedChangedLocalState(api);

    const outcome = await applyBackup(bundle, 'replace');
    expect(outcome).toMatchObject({
      workspacesReplaced: 1,
      documentsReplaced: 1,
      documentsAdded: 0,
      chunksRestored: api.chunks.length,
      embeddingsRestored: api.chunks.length,
    });
    expect(loadWorkspaces()).toEqual([workspaceOne]);
    expect(loadDocuments()).toEqual([api.document]);
    const content = await getDocumentContent('doc-api');
    expect(content.text).toEqual(api.text);
    expect(content.chunks).toEqual(api.chunks);
    const embeddings = await getChunkEmbeddings('doc-api');
    expect(embeddings).toHaveLength(api.chunks.length);
    expect(embeddings.map((item) => item.chunkId)).toEqual(api.chunks.map((item) => item.id));
  });

  it('imports copies with new ids and remaps chunks, embeddings and citations', async () => {
    const api = await storeFixture('doc-api', 'api-guide.txt', 'w1');
    saveWorkspaces([workspaceOne]);
    saveDocuments([api.document]);
    saveFindings([makeFinding()]);
    saveSearchHistory([makeHistoryEntry()]);
    saveSettings({ defaultWorkspaceId: 'w1' });
    const exported = await createBackupZip({
      scope: 'full',
      workspaces: loadWorkspaces(),
      documents: loadDocuments(),
      settings: loadSettings(),
    });
    const bundle = parseBackupZip(exported.bytes);
    await seedChangedLocalState(api);
    saveFindings([]);
    saveSearchHistory([]);

    const outcome = await applyBackup(bundle, 'copy');
    expect(outcome).toMatchObject({
      workspacesAdded: 1,
      workspacesSkipped: 0,
      documentsAdded: 1,
      documentsReplaced: 0,
      documentsSkipped: 0,
      chunksRestored: api.chunks.length,
      embeddingsRestored: api.chunks.length,
      findingsAdded: 1,
      searchesAdded: 1,
    });

    const workspaces = loadWorkspaces();
    expect(workspaces).toHaveLength(2);
    const copiedWorkspace = workspaces.find((item) => item.id !== 'w1')!;
    expect(copiedWorkspace.name).toBe('Work');
    const originalWorkspace = workspaces.find((item) => item.id === 'w1')!;
    expect(originalWorkspace.name).toBe('Local Work');

    const documents = loadDocuments();
    expect(documents).toHaveLength(2);
    const copiedDocument = documents.find((item) => item.id !== 'doc-api')!;
    expect(copiedDocument.workspaceId).toBe(copiedWorkspace.id);
    expect(copiedDocument.name).toBe('api-guide.txt');
    expect(copiedDocument.chunkCount).toBe(api.chunks.length);
    const originalDocument = documents.find((item) => item.id === 'doc-api')!;
    expect(originalDocument.workspaceId).toBe('w1');
    expect(originalDocument.chunkCount).toBe(1);
    expect(await getDocumentContent('doc-api')).toMatchObject({
      text: { text: 'Local text only.' },
    });

    const copiedContent = await getDocumentContent(copiedDocument.id);
    expect(copiedContent.text!.documentId).toBe(copiedDocument.id);
    expect(copiedContent.text!.text).toBe(api.text.text);
    expect(copiedContent.chunks).toHaveLength(api.chunks.length);
    const copiedChunkIds = copiedContent.chunks.map((chunk) => chunk.id);
    for (const chunk of copiedContent.chunks) {
      expect(chunk.documentId).toBe(copiedDocument.id);
      expect(chunk.id.startsWith(`${copiedDocument.id}:`)).toBe(true);
    }
    const copiedEmbeddings = await getChunkEmbeddings(copiedDocument.id);
    expect(copiedEmbeddings).toHaveLength(api.chunks.length);
    for (const embedding of copiedEmbeddings) {
      expect(embedding.documentId).toBe(copiedDocument.id);
      expect(copiedChunkIds).toContain(embedding.chunkId);
    }

    const findings = loadFindings();
    expect(findings).toHaveLength(1);
    expect(findings[0].citations[0].documentId).toBe(copiedDocument.id);
    expect(findings[0].citations[0].chunkId).toBe(`${copiedDocument.id}:0`);
    const history = loadSearchHistory();
    expect(history).toHaveLength(1);
    expect(history[0].documentId).toBe(copiedDocument.id);
    expect(loadSettings()).toEqual({ defaultWorkspaceId: 'w1' });
  });

  it('shows the planned actions before a restore without changing data', async () => {
    const api = await storeFixture('doc-api', 'api-guide.txt', 'w1');
    saveWorkspaces([workspaceOne]);
    saveDocuments([api.document]);
    const exported = await createBackupZip({
      scope: 'workspace',
      scopeId: 'w1',
      workspaces: loadWorkspaces(),
      documents: loadDocuments(),
    });
    const bundle = parseBackupZip(exported.bytes);
    const strategies: ConflictStrategy[] = ['skip', 'copy', 'replace'];
    const actions = strategies.map((strategy) => {
      const plan = planRestore(bundle, strategy, {
        workspaces: loadWorkspaces(),
        documents: loadDocuments(),
      });
      return {
        strategy,
        workspaceAction: plan.workspaces[0].action,
        documentAction: plan.documents[0].action,
      };
    });
    expect(actions).toEqual([
      { strategy: 'skip', workspaceAction: 'skip', documentAction: 'skip' },
      { strategy: 'copy', workspaceAction: 'add', documentAction: 'add' },
      { strategy: 'replace', workspaceAction: 'replace', documentAction: 'replace' },
    ]);
    // Planning must not write to storage.
    expect(loadDocuments()).toEqual([api.document]);
    expect(loadWorkspaces()).toEqual([workspaceOne]);
  });

  it('changes nothing when the import is cancelled', async () => {
    const api = await storeFixture('doc-api', 'api-guide.txt', 'w1');
    saveWorkspaces([workspaceOne]);
    saveDocuments([api.document]);
    const before = api.text.text;
    const exported = await createBackupZip({
      scope: 'workspace',
      scopeId: 'w1',
      workspaces: loadWorkspaces(),
      documents: loadDocuments(),
    });
    const bundle = parseBackupZip(exported.bytes);
    await clearAllContent();
    memory.clear();

    const controller = new AbortController();
    controller.abort();
    await expect(
      applyBackup(bundle, 'skip', { signal: controller.signal }),
    ).rejects.toBeInstanceOf(BackupCancelledError);
    expect(loadWorkspaces()).toEqual([]);
    expect(loadDocuments()).toEqual([]);
    expect(before).toContain('API');
    expect(await getDocumentContent('doc-api')).toEqual({ text: undefined, chunks: [] });
  });

  it('rolls back and keeps current data when browser storage refuses the restore', async () => {
    const api = await storeFixture('doc-api', 'api-guide.txt', 'w1');
    saveWorkspaces([workspaceOne]);
    saveDocuments([api.document]);
    const exported = await createBackupZip({
      scope: 'workspace',
      scopeId: 'w1',
      workspaces: loadWorkspaces(),
      documents: loadDocuments(),
    });
    const bundle = parseBackupZip(exported.bytes);
    await seedChangedLocalState(api);

    memory.failWrites = true;
    await expect(applyBackup(bundle, 'replace')).rejects.toThrow(/No data was changed/);
    memory.failWrites = false;

    expect(loadWorkspaces()).toEqual([{ ...workspaceOne, name: 'Local Work' }]);
    const content = await getDocumentContent('doc-api');
    expect(content.text!.text).toBe('Local text only.');
    expect(content.chunks).toHaveLength(1);
    expect(await getChunkEmbeddings('doc-api')).toEqual([]);
  });

  it('replaces saved content without leaving old chunks or embeddings behind', async () => {
    await storeFixture('doc-api', 'api-guide.txt', 'w1');
    const replacementText: DocumentText = {
      documentId: 'doc-api',
      documentName: 'api-guide.txt',
      text: 'New saved text.',
      pages: ['New saved text.'],
      extractedAt: '2026-02-01T00:00:00.000Z',
    };
    const replacementChunks: TextChunk[] = [
      {
        id: 'doc-api:0',
        documentId: 'doc-api',
        documentName: 'api-guide.txt',
        page: 1,
        index: 0,
        start: 0,
        end: 15,
        text: 'New saved text.',
      },
    ];
    const replacementEmbeddings = makeEmbeddings(replacementChunks, 0.75);
    await restoreDocumentContents([
      {
        documentId: 'doc-api',
        text: replacementText,
        chunks: replacementChunks,
        embeddings: replacementEmbeddings,
        replace: true,
      },
    ]);
    const content = await getDocumentContent('doc-api');
    expect(content.text).toEqual(replacementText);
    expect(content.chunks).toEqual(replacementChunks);
    const embeddings = await getChunkEmbeddings('doc-api');
    expect(embeddings).toHaveLength(1);
    expect(Array.from(embeddings[0].vector)).toEqual([0.75, 1, 0.5, 0.125]);
    expect(embeddings[0].chunkId).toBe('doc-api:0');
    expect(content.chunks.map((chunk) => chunk.text).join(' ')).not.toContain(
      '100 requests per minute',
    );
  });
});

describe('backup with empty search history', () => {
  it('includes saved search history only in full backups', async () => {
    await seedFullState();
    memory.removeItem(SEARCH_HISTORY_KEY);
    const full = await createBackupZip({
      scope: 'full',
      workspaces: loadWorkspaces(),
      documents: loadDocuments(),
      settings: loadSettings(),
    });
    const bundle: BackupBundle = parseBackupZip(full.bytes);
    expect(bundle.searchHistory).toEqual([]);
    expect(bundle.findings).toHaveLength(1);
  });
});
