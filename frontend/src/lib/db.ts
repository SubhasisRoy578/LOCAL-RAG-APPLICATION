import type { ChunkEmbedding, DocumentText, TextChunk } from '@/types';
import {
  embeddingStorageBytes,
  jsonStorageBytes,
  type StorageUsageBreakdown,
} from '@/lib/storageUsage';
import { LocalStorageError, toLocalStorageError } from '@/lib/storageErrors';

/**
 * Local storage for extracted text, chunks and chunk embeddings.
 * Uses IndexedDB because localStorage is too small for full documents and vectors.
 */
const DB_NAME = 'localrag';
const DB_VERSION = 2;
const TEXT_STORE = 'documentText';
const CHUNK_STORE = 'documentChunks';
const EMBEDDING_STORE = 'chunkEmbeddings';
const DOCUMENT_INDEX = 'documentId';
const WRITE_FALLBACK = 'Local data could not be saved in this browser. Try again.';
const READ_FALLBACK = 'Local data could not be read from this browser. Try again.';

let dbPromise: Promise<IDBDatabase> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTextChunk(value: unknown): value is TextChunk {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.documentId === 'string' &&
    typeof value.documentName === 'string' &&
    typeof value.text === 'string' &&
    typeof value.page === 'number' &&
    Number.isFinite(value.page) &&
    typeof value.index === 'number' &&
    Number.isFinite(value.index) &&
    typeof value.start === 'number' &&
    Number.isFinite(value.start) &&
    typeof value.end === 'number' &&
    Number.isFinite(value.end)
  );
}

function isDocumentText(value: unknown): value is DocumentText {
  if (!isRecord(value)) return false;
  return (
    typeof value.documentId === 'string' &&
    typeof value.documentName === 'string' &&
    typeof value.text === 'string' &&
    typeof value.extractedAt === 'string' &&
    Array.isArray(value.pages) &&
    value.pages.every((page) => typeof page === 'string')
  );
}

function isChunkEmbedding(value: unknown): value is ChunkEmbedding {
  if (!isRecord(value)) return false;
  const vector = value.vector;
  return (
    typeof value.chunkId === 'string' &&
    typeof value.documentId === 'string' &&
    typeof value.model === 'string' &&
    typeof value.createdAt === 'string' &&
    typeof value.chunkIndex === 'number' &&
    Number.isFinite(value.chunkIndex) &&
    typeof value.dimensions === 'number' &&
    Number.isFinite(value.dimensions) &&
    vector instanceof Float32Array &&
    vector.length === value.dimensions
  );
}

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(
          new LocalStorageError(
            'unavailable',
            'This browser does not support local document storage.',
          ),
        );
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(TEXT_STORE)) {
          db.createObjectStore(TEXT_STORE, { keyPath: 'documentId' });
        }
        if (!db.objectStoreNames.contains(CHUNK_STORE)) {
          const store = db.createObjectStore(CHUNK_STORE, { keyPath: 'id' });
          store.createIndex(DOCUMENT_INDEX, 'documentId', { unique: false });
        }
        if (!db.objectStoreNames.contains(EMBEDDING_STORE)) {
          const store = db.createObjectStore(EMBEDDING_STORE, { keyPath: 'chunkId' });
          store.createIndex(DOCUMENT_INDEX, 'documentId', { unique: false });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        // Let another tab upgrade the database without being blocked.
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        db.onclose = () => {
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () =>
        reject(
          toLocalStorageError(
            request.error,
            'Local data could not be opened in this browser. Try again.',
          ),
        );
      request.onblocked = () =>
        reject(
          new LocalStorageError(
            'unavailable',
            'Local data is blocked by another tab. Close other LocalRAG tabs and try again.',
          ),
        );
    });
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
}

function runTransaction(
  db: IDBDatabase,
  stores: string[],
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(stores, mode);
    } catch (error) {
      reject(toLocalStorageError(error, WRITE_FALLBACK));
      return;
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(toLocalStorageError(tx.error, WRITE_FALLBACK));
    tx.onabort = () => reject(toLocalStorageError(tx.error, WRITE_FALLBACK));
    try {
      work(tx);
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // Transaction already finished.
      }
      reject(toLocalStorageError(error, WRITE_FALLBACK));
    }
  });
}

/** Delete all records of one document from a store that has a documentId index. */
function deleteByDocument(tx: IDBTransaction, storeName: string, documentId: string): void {
  const store = tx.objectStore(storeName);
  const keysRequest = store.index(DOCUMENT_INDEX).getAllKeys(IDBKeyRange.only(documentId));
  keysRequest.onsuccess = () => {
    for (const key of keysRequest.result) {
      store.delete(key);
    }
  };
}

export async function saveDocumentContent(
  text: DocumentText,
  chunks: TextChunk[],
): Promise<void> {
  const db = await openDb();
  await runTransaction(db, [TEXT_STORE, CHUNK_STORE], 'readwrite', (tx) => {
    tx.objectStore(TEXT_STORE).put(text);
    const chunkStore = tx.objectStore(CHUNK_STORE);
    for (const chunk of chunks) {
      chunkStore.put(chunk);
    }
  });
}

export async function getDocumentContent(
  documentId: string,
): Promise<{ text: DocumentText | undefined; chunks: TextChunk[] }> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([TEXT_STORE, CHUNK_STORE], 'readonly');
    const textRequest = tx.objectStore(TEXT_STORE).get(documentId) as IDBRequest<
      DocumentText | undefined
    >;
    const chunksRequest = tx
      .objectStore(CHUNK_STORE)
      .index(DOCUMENT_INDEX)
      .getAll(IDBKeyRange.only(documentId)) as IDBRequest<TextChunk[]>;
    tx.oncomplete = () => {
      const chunks = (chunksRequest.result ?? [])
        .filter(isTextChunk)
        .sort((a, b) => a.index - b.index);
      const text = isDocumentText(textRequest.result) ? textRequest.result : undefined;
      resolve({ text, chunks });
    };
    tx.onerror = () => reject(toLocalStorageError(tx.error, READ_FALLBACK));
    tx.onabort = () => reject(toLocalStorageError(tx.error, READ_FALLBACK));
  });
}

export async function deleteDocumentContent(documentId: string): Promise<void> {
  const db = await openDb();
  await runTransaction(
    db,
    [TEXT_STORE, CHUNK_STORE, EMBEDDING_STORE],
    'readwrite',
    (tx) => {
      tx.objectStore(TEXT_STORE).delete(documentId);
      deleteByDocument(tx, CHUNK_STORE, documentId);
      deleteByDocument(tx, EMBEDDING_STORE, documentId);
    },
  );
}

export async function clearAllContent(): Promise<void> {
  const db = await openDb();
  await runTransaction(
    db,
    [TEXT_STORE, CHUNK_STORE, EMBEDDING_STORE],
    'readwrite',
    (tx) => {
      tx.objectStore(TEXT_STORE).clear();
      tx.objectStore(CHUNK_STORE).clear();
      tx.objectStore(EMBEDDING_STORE).clear();
    },
  );
}

export interface RestoredDocumentContent {
  documentId: string;
  text: DocumentText | null;
  chunks: TextChunk[];
  embeddings: ChunkEmbedding[];
  /** True when old saved content of this document must be removed first. */
  replace: boolean;
}

/**
 * Save the content of many restored documents in one transaction. If any
 * record fails to save, the whole restore is rolled back.
 */
export async function restoreDocumentContents(
  records: RestoredDocumentContent[],
): Promise<void> {
  if (records.length === 0) return;
  const db = await openDb();
  await runTransaction(
    db,
    [TEXT_STORE, CHUNK_STORE, EMBEDDING_STORE],
    'readwrite',
    (tx) => {
      const textStore = tx.objectStore(TEXT_STORE);
      const chunkStore = tx.objectStore(CHUNK_STORE);
      const embeddingStore = tx.objectStore(EMBEDDING_STORE);
      const apply = (record: RestoredDocumentContent) => {
        if (record.text) textStore.put(record.text);
        for (const chunk of record.chunks) chunkStore.put(chunk);
        for (const embedding of record.embeddings) embeddingStore.put(embedding);
      };
      for (const record of records) {
        if (!record.replace) {
          apply(record);
          continue;
        }
        textStore.delete(record.documentId);
        let pending = 2;
        const removed = () => {
          pending -= 1;
          if (pending === 0) apply(record);
        };
        const chunkKeys = chunkStore
          .index(DOCUMENT_INDEX)
          .getAllKeys(IDBKeyRange.only(record.documentId));
        chunkKeys.onsuccess = () => {
          for (const key of chunkKeys.result) chunkStore.delete(key);
          removed();
        };
        const embeddingKeys = embeddingStore
          .index(DOCUMENT_INDEX)
          .getAllKeys(IDBKeyRange.only(record.documentId));
        embeddingKeys.onsuccess = () => {
          for (const key of embeddingKeys.result) embeddingStore.delete(key);
          removed();
        };
      }
    },
  );
}

/** Save embeddings. Existing records with the same chunkId are replaced. */
export async function saveChunkEmbeddings(records: ChunkEmbedding[]): Promise<void> {
  if (records.length === 0) return;
  const db = await openDb();
  await runTransaction(db, [EMBEDDING_STORE], 'readwrite', (tx) => {
    const store = tx.objectStore(EMBEDDING_STORE);
    for (const record of records) {
      store.put(record);
    }
  });
}

/** Replace all embeddings of one document with a new complete set. */
export async function replaceDocumentEmbeddings(
  documentId: string,
  records: ChunkEmbedding[],
): Promise<void> {
  const db = await openDb();
  await runTransaction(db, [EMBEDDING_STORE], 'readwrite', (tx) => {
    const store = tx.objectStore(EMBEDDING_STORE);
    const keysRequest = store.index(DOCUMENT_INDEX).getAllKeys(IDBKeyRange.only(documentId));
    keysRequest.onsuccess = () => {
      for (const key of keysRequest.result) {
        store.delete(key);
      }
      for (const record of records) {
        store.put(record);
      }
    };
  });
}

/** Delete saved embeddings of one document that do not belong to a current chunk. */
export async function deleteEmbeddingsNotIn(
  documentId: string,
  keepChunkIds: Set<string>,
): Promise<void> {
  const db = await openDb();
  await runTransaction(db, [EMBEDDING_STORE], 'readwrite', (tx) => {
    const store = tx.objectStore(EMBEDDING_STORE);
    const keysRequest = store.index(DOCUMENT_INDEX).getAllKeys(IDBKeyRange.only(documentId));
    keysRequest.onsuccess = () => {
      for (const key of keysRequest.result) {
        if (typeof key === 'string' && !keepChunkIds.has(key)) {
          store.delete(key);
        }
      }
    };
  });
}

/** Read all saved chunks and embeddings in one transaction for local search. */
export async function getSearchContent(): Promise<{
  chunks: TextChunk[];
  embeddings: ChunkEmbedding[];
}> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([CHUNK_STORE, EMBEDDING_STORE], 'readonly');
    const chunksRequest = tx.objectStore(CHUNK_STORE).getAll() as IDBRequest<TextChunk[]>;
    const embeddingsRequest = tx
      .objectStore(EMBEDDING_STORE)
      .getAll() as IDBRequest<ChunkEmbedding[]>;
    tx.oncomplete = () => {
      resolve({
        chunks: (chunksRequest.result ?? []).filter(isTextChunk),
        embeddings: (embeddingsRequest.result ?? []).filter(isChunkEmbedding),
      });
    };
    tx.onerror = () => reject(toLocalStorageError(tx.error, READ_FALLBACK));
    tx.onabort = () => reject(toLocalStorageError(tx.error, READ_FALLBACK));
  });
}

/** Replace saved text and chunks of one document, and clear old embeddings. */
export async function replaceDocumentContent(
  text: DocumentText,
  chunks: TextChunk[],
): Promise<void> {
  const db = await openDb();
  await runTransaction(
    db,
    [TEXT_STORE, CHUNK_STORE, EMBEDDING_STORE],
    'readwrite',
    (tx) => {
      tx.objectStore(TEXT_STORE).put(text);
      const chunkStore = tx.objectStore(CHUNK_STORE);
      const embeddingStore = tx.objectStore(EMBEDDING_STORE);
      const chunkKeys = chunkStore
        .index(DOCUMENT_INDEX)
        .getAllKeys(IDBKeyRange.only(text.documentId));
      const embeddingKeys = embeddingStore
        .index(DOCUMENT_INDEX)
        .getAllKeys(IDBKeyRange.only(text.documentId));
      embeddingKeys.onsuccess = () => {
        for (const key of embeddingKeys.result) {
          embeddingStore.delete(key);
        }
      };
      chunkKeys.onsuccess = () => {
        for (const key of chunkKeys.result) {
          chunkStore.delete(key);
        }
        for (const chunk of chunks) {
          chunkStore.put(chunk);
        }
      };
    },
  );
}

/** Update the document name on the saved text and chunks. */
export async function renameDocumentContent(
  documentId: string,
  name: string,
): Promise<void> {
  const db = await openDb();
  await runTransaction(db, [TEXT_STORE, CHUNK_STORE], 'readwrite', (tx) => {
    const textStore = tx.objectStore(TEXT_STORE);
    const textRequest = textStore.get(documentId) as IDBRequest<DocumentText | undefined>;
    textRequest.onsuccess = () => {
      const text = textRequest.result;
      if (text) textStore.put({ ...text, documentName: name });
    };
    const chunkStore = tx.objectStore(CHUNK_STORE);
    const chunksRequest = chunkStore
      .index(DOCUMENT_INDEX)
      .getAll(IDBKeyRange.only(documentId)) as IDBRequest<TextChunk[]>;
    chunksRequest.onsuccess = () => {
      for (const chunk of chunksRequest.result ?? []) {
        chunkStore.put({ ...chunk, documentName: name });
      }
    };
  });
}

/** Read saved full text of all documents for duplicate detection. */
export async function getAllDocumentTexts(): Promise<DocumentText[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([TEXT_STORE], 'readonly');
    const request = tx.objectStore(TEXT_STORE).getAll() as IDBRequest<DocumentText[]>;
    tx.oncomplete = () => resolve((request.result ?? []).filter(isDocumentText));
    tx.onerror = () => reject(toLocalStorageError(tx.error, READ_FALLBACK));
    tx.onabort = () => reject(toLocalStorageError(tx.error, READ_FALLBACK));
  });
}

/**
 * Measure stored text, chunks and embeddings for storage monitoring.
 * Uses cursors so large stores are not copied into memory at once.
 */
export async function getStorageBreakdown(): Promise<StorageUsageBreakdown> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([TEXT_STORE, CHUNK_STORE, EMBEDDING_STORE], 'readonly');
    const usage: StorageUsageBreakdown = {
      textCount: 0,
      chunkCount: 0,
      embeddingCount: 0,
      textBytes: 0,
      chunkBytes: 0,
      embeddingBytes: 0,
      metadataBytes: 0,
      totalBytes: 0,
    };

    const textCursor = tx.objectStore(TEXT_STORE).openCursor();
    textCursor.onsuccess = () => {
      const cursor = textCursor.result;
      if (!cursor) return;
      usage.textCount += 1;
      usage.textBytes += jsonStorageBytes(cursor.value);
      cursor.continue();
    };

    const chunkCursor = tx.objectStore(CHUNK_STORE).openCursor();
    chunkCursor.onsuccess = () => {
      const cursor = chunkCursor.result;
      if (!cursor) return;
      usage.chunkCount += 1;
      usage.chunkBytes += jsonStorageBytes(cursor.value);
      cursor.continue();
    };

    const embeddingCursor = tx.objectStore(EMBEDDING_STORE).openCursor();
    embeddingCursor.onsuccess = () => {
      const cursor = embeddingCursor.result;
      if (!cursor) return;
      usage.embeddingCount += 1;
      try {
        usage.embeddingBytes += embeddingStorageBytes(cursor.value as ChunkEmbedding);
      } catch {
        // A damaged record does not stop the storage report.
      }
      cursor.continue();
    };

    tx.oncomplete = () => {
      usage.totalBytes =
        usage.textBytes + usage.chunkBytes + usage.embeddingBytes + usage.metadataBytes;
      resolve(usage);
    };
    tx.onerror = () => reject(toLocalStorageError(tx.error, READ_FALLBACK));
    tx.onabort = () => reject(toLocalStorageError(tx.error, READ_FALLBACK));
  });
}

export async function getChunkEmbeddings(documentId: string): Promise<ChunkEmbedding[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([EMBEDDING_STORE], 'readonly');
    const request = tx
      .objectStore(EMBEDDING_STORE)
      .index(DOCUMENT_INDEX)
      .getAll(IDBKeyRange.only(documentId)) as IDBRequest<ChunkEmbedding[]>;
    tx.oncomplete = () => {
      resolve(
        (request.result ?? [])
          .filter(isChunkEmbedding)
          .sort((a, b) => a.chunkIndex - b.chunkIndex),
      );
    };
    tx.onerror = () => reject(toLocalStorageError(tx.error, READ_FALLBACK));
    tx.onabort = () => reject(toLocalStorageError(tx.error, READ_FALLBACK));
  });
}

/** Stored content measures for one document, used by the analytics page. */
export interface StoredDocumentStats {
  documentId: string;
  textCount: number;
  chunkCount: number;
  chunkCharacters: number;
  minChunkCharacters: number | null;
  maxChunkCharacters: number | null;
  embeddingCount: number;
  validEmbeddingCount: number;
  embeddingDimensions: number[];
  embeddingModels: string[];
}

/** Measured size and counts of saved text, chunks and embeddings. */
export interface StoredContentSummary {
  documents: StoredDocumentStats[];
  textCount: number;
  chunkCount: number;
  chunkCharacters: number;
  embeddingCount: number;
  validEmbeddingCount: number;
  embeddingDimensions: number[];
  embeddingModels: string[];
  textBytes: number;
  chunkBytes: number;
  embeddingBytes: number;
}

function addUniqueNumber(list: number[], value: number): void {
  if (!list.includes(value)) list.push(value);
}

function addUniqueString(list: string[], value: string): void {
  if (!list.includes(value)) list.push(value);
}

/**
 * Read stored content measures with cursors in one transaction, so large
 * stores are not copied into memory. This does not change saved data.
 */
export async function getAnalyticsContentSummary(): Promise<StoredContentSummary> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([TEXT_STORE, CHUNK_STORE, EMBEDDING_STORE], 'readonly');
    const statsByDocument = new Map<string, StoredDocumentStats>();
    const chunkIds = new Set<string>();
    const dimensionSet = new Set<number>();
    const modelSet = new Set<string>();
    const summary: StoredContentSummary = {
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
    };
    const statsFor = (documentId: string): StoredDocumentStats => {
      let stats = statsByDocument.get(documentId);
      if (!stats) {
        stats = {
          documentId,
          textCount: 0,
          chunkCount: 0,
          chunkCharacters: 0,
          minChunkCharacters: null,
          maxChunkCharacters: null,
          embeddingCount: 0,
          validEmbeddingCount: 0,
          embeddingDimensions: [],
          embeddingModels: [],
        };
        statsByDocument.set(documentId, stats);
      }
      return stats;
    };
    interface EmbeddingMeta {
      chunkId: string;
      documentId: string;
      model: string;
      dimensions: number;
      validShape: boolean;
    }
    const embeddingMeta: EmbeddingMeta[] = [];

    const textCursor = tx.objectStore(TEXT_STORE).openCursor();
    textCursor.onsuccess = () => {
      const cursor = textCursor.result;
      if (!cursor) return;
      const value: unknown = cursor.value;
      if (isDocumentText(value)) {
        summary.textCount += 1;
        summary.textBytes += jsonStorageBytes(value);
        statsFor(value.documentId).textCount += 1;
      }
      cursor.continue();
    };

    const chunkCursor = tx.objectStore(CHUNK_STORE).openCursor();
    chunkCursor.onsuccess = () => {
      const cursor = chunkCursor.result;
      if (!cursor) return;
      const value: unknown = cursor.value;
      if (isTextChunk(value)) {
        const characters = value.text.length;
        summary.chunkCount += 1;
        summary.chunkCharacters += characters;
        summary.chunkBytes += jsonStorageBytes(value);
        const stats = statsFor(value.documentId);
        stats.chunkCount += 1;
        stats.chunkCharacters += characters;
        stats.minChunkCharacters =
          stats.minChunkCharacters === null
            ? characters
            : Math.min(stats.minChunkCharacters, characters);
        stats.maxChunkCharacters =
          stats.maxChunkCharacters === null
            ? characters
            : Math.max(stats.maxChunkCharacters, characters);
        chunkIds.add(value.id);
      }
      cursor.continue();
    };

    const embeddingCursor = tx.objectStore(EMBEDDING_STORE).openCursor();
    embeddingCursor.onsuccess = () => {
      const cursor = embeddingCursor.result;
      if (!cursor) return;
      const raw: unknown = cursor.value;
      summary.embeddingCount += 1;
      try {
        summary.embeddingBytes += embeddingStorageBytes(raw as ChunkEmbedding);
      } catch {
        // A damaged record does not stop the storage report.
      }
      if (isRecord(raw)) {
        const documentId = raw.documentId;
        if (typeof documentId === 'string') {
          statsFor(documentId).embeddingCount += 1;
        }
        if (
          typeof raw.chunkId === 'string' &&
          typeof documentId === 'string' &&
          typeof raw.model === 'string' &&
          typeof raw.dimensions === 'number' &&
          Number.isFinite(raw.dimensions) &&
          raw.dimensions > 0
        ) {
          embeddingMeta.push({
            chunkId: raw.chunkId,
            documentId,
            model: raw.model,
            dimensions: raw.dimensions,
            validShape: isChunkEmbedding(raw),
          });
        }
      }
      cursor.continue();
    };

    tx.oncomplete = () => {
      for (const meta of embeddingMeta) {
        if (!meta.validShape || !chunkIds.has(meta.chunkId)) continue;
        const stats = statsFor(meta.documentId);
        stats.validEmbeddingCount += 1;
        summary.validEmbeddingCount += 1;
        addUniqueNumber(stats.embeddingDimensions, meta.dimensions);
        addUniqueString(stats.embeddingModels, meta.model);
        if (!dimensionSet.has(meta.dimensions)) {
          dimensionSet.add(meta.dimensions);
          summary.embeddingDimensions.push(meta.dimensions);
        }
        if (!modelSet.has(meta.model)) {
          modelSet.add(meta.model);
          summary.embeddingModels.push(meta.model);
        }
      }
      summary.embeddingDimensions.sort((a, b) => a - b);
      summary.embeddingModels.sort();
      for (const stats of statsByDocument.values()) {
        stats.embeddingDimensions.sort((a, b) => a - b);
        stats.embeddingModels.sort();
      }
      summary.documents = [...statsByDocument.values()].sort((a, b) =>
        a.documentId.localeCompare(b.documentId),
      );
      resolve(summary);
    };
    tx.onerror = () => reject(toLocalStorageError(tx.error, READ_FALLBACK));
    tx.onabort = () => reject(toLocalStorageError(tx.error, READ_FALLBACK));
  });
}
