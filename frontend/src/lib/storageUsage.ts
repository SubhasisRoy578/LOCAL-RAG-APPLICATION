import type { ChunkEmbedding, DocumentText, TextChunk } from '@/types';

const encoder = new TextEncoder();

export function utf8Bytes(value: string): number {
  return encoder.encode(value).length;
}

export interface StorageUsageInput {
  texts: DocumentText[];
  chunks: TextChunk[];
  embeddings: ChunkEmbedding[];
  /** Bytes used by localStorage metadata, when available. */
  metadataBytes?: number;
}

export interface StorageUsageBreakdown {
  textCount: number;
  chunkCount: number;
  embeddingCount: number;
  textBytes: number;
  chunkBytes: number;
  embeddingBytes: number;
  metadataBytes: number;
  totalBytes: number;
}

function jsonBytes(value: unknown): number {
  try {
    return utf8Bytes(JSON.stringify(value));
  } catch {
    return 0;
  }
}

/** Measured size of one saved record when it is stored as JSON. */
export function jsonStorageBytes(value: unknown): number {
  return jsonBytes(value);
}

/** Measured size of one chunk embedding: metadata bytes plus the vector bytes. */
export function embeddingStorageBytes(embedding: ChunkEmbedding): number {
  const vector = embedding.vector;
  const vectorBytes = vector instanceof Float32Array ? vector.byteLength : 0;
  return (
    jsonBytes({
      chunkId: embedding.chunkId,
      documentId: embedding.documentId,
      chunkIndex: embedding.chunkIndex,
      model: embedding.model,
      dimensions: embedding.dimensions,
      createdAt: embedding.createdAt,
    }) + vectorBytes
  );
}

/** Measure saved LocalRAG content. This uses the real stored records. */
export function computeStorageUsage(input: StorageUsageInput): StorageUsageBreakdown {
  let textBytes = 0;
  for (const text of input.texts) {
    textBytes += jsonBytes(text);
  }
  let chunkBytes = 0;
  for (const chunk of input.chunks) {
    chunkBytes += jsonBytes(chunk);
  }
  let embeddingBytes = 0;
  for (const embedding of input.embeddings) {
    embeddingBytes += embeddingStorageBytes(embedding);
  }
  const metadataBytes = Math.max(0, Math.round(input.metadataBytes ?? 0));
  return {
    textCount: input.texts.length,
    chunkCount: input.chunks.length,
    embeddingCount: input.embeddings.length,
    textBytes,
    chunkBytes,
    embeddingBytes,
    metadataBytes,
    totalBytes: textBytes + chunkBytes + embeddingBytes + metadataBytes,
  };
}

export interface BrowserStorageEstimate {
  supported: boolean;
  usageBytes: number | null;
  quotaBytes: number | null;
}

/** Ask the browser for its storage estimate when the API is available. */
export async function estimateBrowserStorage(): Promise<BrowserStorageEstimate> {
  try {
    if (typeof navigator === 'undefined') {
      return { supported: false, usageBytes: null, quotaBytes: null };
    }
    const storage = (navigator as { storage?: { estimate?: () => Promise<{ usage?: number; quota?: number }> } }).storage;
    if (!storage?.estimate) {
      return { supported: false, usageBytes: null, quotaBytes: null };
    }
    const estimate = await storage.estimate();
    return {
      supported: true,
      usageBytes: typeof estimate.usage === 'number' ? estimate.usage : null,
      quotaBytes: typeof estimate.quota === 'number' ? estimate.quota : null,
    };
  } catch {
    return { supported: false, usageBytes: null, quotaBytes: null };
  }
}

/** True when the browser reports enough free storage, or cannot report it. */
export async function hasEnoughStorageFor(
  neededBytes: number,
  reserveBytes = 2 * 1024 * 1024,
): Promise<boolean> {
  if (!Number.isFinite(neededBytes) || neededBytes <= 0) return true;
  const estimate = await estimateBrowserStorage();
  if (
    !estimate.supported ||
    estimate.usageBytes === null ||
    estimate.quotaBytes === null
  ) {
    return true;
  }
  const free = estimate.quotaBytes - estimate.usageBytes;
  return free >= neededBytes + reserveBytes;
}

export function formatStorageSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Total size of LocalRAG metadata saved in localStorage. */
export function getLocalStorageUsageBytes(): number {
  try {
    if (typeof localStorage === 'undefined') return 0;
    let total = 0;
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key || !key.startsWith('localrag.')) continue;
      const value = localStorage.getItem(key) ?? '';
      total += utf8Bytes(key) + utf8Bytes(value);
    }
    return total;
  } catch {
    return 0;
  }
}
