import type { ChunkEmbedding, EmbeddingBackend, TextChunk } from '@/types';
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL_ID,
  type EmbedRequest,
  type EmbedWorkerMessage,
} from '@/lib/embeddingConfig';
import { deleteEmbeddingsNotIn, getChunkEmbeddings, saveChunkEmbeddings } from '@/lib/db';
import { notifyModelCacheChanged } from '@/lib/modelStatus';
import { describeStorageError } from '@/lib/storageErrors';

/** An error with a message that is safe to show to the user. */
export class EmbeddingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EmbeddingError';
  }
}

/** The user cancelled the embedding job. */
export class EmbeddingCancelledError extends Error {
  constructor() {
    super('Creating embeddings was cancelled.');
    this.name = 'EmbeddingCancelledError';
  }
}

export type EmbeddingProgress =
  | { stage: 'download'; percent: number; message: string }
  | { stage: 'loading'; message: string }
  | { stage: 'embedding'; done: number; total: number; message: string }
  | { stage: 'retrying'; attempt: number; maxAttempts: number; message: string };

/** Time without a worker message before the worker is treated as stopped. */
export const EMBEDDING_WORKER_TIMEOUT_MS = 90_000;

export interface EmbedOptions {
  onProgress?: (progress: EmbeddingProgress) => void;
  /** How many times the whole job is tried. Default is 2. */
  maxAttempts?: number;
  /** Use a fixed backend instead of automatic selection. Used for testing WASM. */
  forceBackend?: EmbeddingBackend;
  signal?: AbortSignal;
  /** Reset the stopped-worker timer after this many milliseconds. */
  timeoutMs?: number;
}

export interface EmbedResult {
  vectors: Float32Array[];
  dimensions: number;
  backend: EmbeddingBackend;
  model: string;
  attempts: number;
}

/** The part of the Worker interface that the client uses. */
export interface EmbeddingWorker {
  postMessage(message: EmbedRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<EmbedWorkerMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}

type WorkerFactory = () => EmbeddingWorker;

export const WORKER_UNSUPPORTED_MESSAGE =
  'This browser does not support background workers. Keyword search and saved documents still work.';

/** Start a new embedding worker. Exported so tests can mix it with a fake worker. */
export function createEmbeddingWorker(): EmbeddingWorker {
  if (typeof Worker === 'undefined') {
    throw new EmbeddingError(WORKER_UNSUPPORTED_MESSAGE);
  }
  const worker = new Worker(new URL('../workers/embedding.worker.ts', import.meta.url), {
    type: 'module',
    name: 'localrag-embeddings',
  });
  return worker as unknown as EmbeddingWorker;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function validateResult(message: Extract<EmbedWorkerMessage, { type: 'result' }>, expected: number) {
  if (!Array.isArray(message.vectors) || message.vectors.length !== expected) {
    throw new EmbeddingError('The embedding model returned an unexpected number of results. Try again.');
  }
  if (message.dimensions !== EMBEDDING_DIMENSIONS) {
    throw new EmbeddingError(
      `The embedding model returned ${message.dimensions} values per chunk instead of ${EMBEDDING_DIMENSIONS}.`,
    );
  }
  const vectors = message.vectors.map((raw) => {
    const vector = raw instanceof Float32Array ? raw : new Float32Array(raw);
    if (vector.length !== EMBEDDING_DIMENSIONS) {
      throw new EmbeddingError('The embedding model returned a vector with a wrong size.');
    }
    for (const value of vector) {
      if (!Number.isFinite(value)) {
        throw new EmbeddingError('The embedding model returned an invalid value. Try again.');
      }
    }
    return vector;
  });
  if (message.backend !== 'webgpu' && message.backend !== 'wasm') {
    throw new EmbeddingError('The embedding model reported an unknown backend.');
  }
  return vectors;
}

/**
 * Runs embedding jobs in one Web Worker. Only one job runs at a time.
 * A failed or stopped worker is replaced and the job is tried again. Cancel
 * stops the worker at once.
 */
export class EmbeddingClient {
  private worker: EmbeddingWorker | null = null;
  private readonly workerFactory: WorkerFactory;
  private active: { id: number; reject: (error: Error) => void; cleanup: () => void } | null = null;
  private nextId = 1;
  private busy = false;
  private cancelRequested = false;

  constructor(workerFactory: WorkerFactory = createEmbeddingWorker) {
    this.workerFactory = workerFactory;
  }

  get isBusy(): boolean {
    return this.busy;
  }

  /** Free the worker and its model when no job is running. */
  dispose(): void {
    if (this.busy) return;
    this.disposeWorker();
  }

  /** Stop the current job and free the model. The job rejects with EmbeddingCancelledError. */
  cancel(): void {
    if (!this.busy) return;
    this.cancelRequested = true;
    const active = this.active;
    this.active = null;
    active?.cleanup();
    this.disposeWorker();
    active?.reject(new EmbeddingCancelledError());
  }

  async embed(texts: string[], options: EmbedOptions = {}): Promise<EmbedResult> {
    if (this.busy) {
      throw new EmbeddingError('Embeddings are already being created. Wait for that job to finish or cancel it.');
    }
    const signal = options.signal;
    if (signal?.aborted) throw new EmbeddingCancelledError();

    const clean = texts.map((text) => (typeof text === 'string' ? text.trim() : ''));
    if (clean.length === 0) {
      throw new EmbeddingError('There is no text to embed.');
    }

    const maxAttempts = Math.max(1, Math.trunc(options.maxAttempts ?? 2));
    const timeoutMs = options.timeoutMs ?? EMBEDDING_WORKER_TIMEOUT_MS;
    const onProgress = options.onProgress;
    const onAbort = () => this.cancel();

    this.busy = true;
    this.cancelRequested = false;
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      let lastError: EmbeddingError | null = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (this.cancelRequested) throw new EmbeddingCancelledError();
        try {
          const result = await this.runOnce(clean, options.forceBackend, onProgress, timeoutMs);
          return { ...result, attempts: attempt };
        } catch (error) {
          if (error instanceof EmbeddingCancelledError) throw error;
          lastError =
            error instanceof EmbeddingError
              ? error
              : new EmbeddingError('The embedding model failed. Try again.');
          // Start the next attempt with a new worker so old state is gone.
          this.disposeWorker();
          if (lastError.message === WORKER_UNSUPPORTED_MESSAGE) throw lastError;
          if (attempt < maxAttempts) {
            if (this.cancelRequested) throw new EmbeddingCancelledError();
            onProgress?.({
              stage: 'retrying',
              attempt: attempt + 1,
              maxAttempts,
              message: `The model failed. Trying again (${attempt + 1} of ${maxAttempts})`,
            });
            await wait(400);
            if (this.cancelRequested) throw new EmbeddingCancelledError();
          }
        }
      }
      throw lastError ?? new EmbeddingError('The embedding model failed. Try again.');
    } finally {
      this.busy = false;
      this.cancelRequested = false;
      this.active = null;
      signal?.removeEventListener('abort', onAbort);
    }
  }

  private ensureWorker(): EmbeddingWorker {
    if (!this.worker) {
      this.worker = this.workerFactory();
    }
    return this.worker;
  }

  private disposeWorker(): void {
    const worker = this.worker;
    this.worker = null;
    if (!worker) return;
    try {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    } catch {
      // The worker is already gone.
    }
  }

  private runOnce(
    texts: string[],
    forceBackend: EmbeddingBackend | undefined,
    onProgress: ((progress: EmbeddingProgress) => void) | undefined,
    timeoutMs: number,
  ): Promise<Omit<EmbedResult, 'attempts'>> {
    return new Promise((resolve, reject) => {
      let worker: EmbeddingWorker;
      try {
        worker = this.ensureWorker();
      } catch (error) {
        reject(
          new EmbeddingError(
            error instanceof EmbeddingError
              ? error.message
              : 'The embedding worker could not start in this browser.',
          ),
        );
        return;
      }

      const id = this.nextId;
      this.nextId += 1;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const clearTimer = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
      };
      const active = { id, reject, cleanup: clearTimer };
      this.active = active;

      const armTimer = () => {
        clearTimer();
        const limit = timeoutMs > 0 ? timeoutMs : EMBEDDING_WORKER_TIMEOUT_MS;
        timer = setTimeout(() => {
          if (this.active !== active) return;
          clearTimer();
          this.active = null;
          this.disposeWorker();
          reject(
            new EmbeddingError(
              'The embedding model stopped responding. The job was stopped and will be tried again.',
            ),
          );
        }, limit);
      };

      const fail = (message: string) => {
        if (this.active === active) this.active = null;
        clearTimer();
        reject(new EmbeddingError(message));
      };

      worker.onmessage = (event) => {
        if (this.active !== active) return;
        const message = event.data;
        if (!message || message.id !== id) return;
        // Any message from the worker means it is still alive.
        armTimer();
        switch (message.type) {
          case 'download':
            onProgress?.({
              stage: 'download',
              percent: Math.max(0, Math.min(100, message.percent)),
              message: message.message,
            });
            break;
          case 'loading':
            onProgress?.({ stage: 'loading', message: message.message });
            break;
          case 'embedding':
            onProgress?.({
              stage: 'embedding',
              done: 0,
              total: texts.length,
              message: message.message,
            });
            break;
          case 'progress':
            onProgress?.({
              stage: 'embedding',
              done: message.done,
              total: message.total,
              message: `Creating embeddings: chunk ${message.done} of ${message.total}`,
            });
            break;
          case 'result':
            try {
              const vectors = validateResult(message, texts.length);
              clearTimer();
              if (this.active === active) this.active = null;
              resolve({
                vectors,
                dimensions: message.dimensions,
                backend: message.backend,
                model: message.model,
              });
            } catch (error) {
              fail(
                error instanceof EmbeddingError
                  ? error.message
                  : 'The embedding model returned invalid data. Try again.',
              );
            }
            break;
          case 'error':
            fail(message.message || 'The embedding model failed. Try again.');
            break;
        }
      };

      worker.onerror = () => {
        if (this.active !== active) return;
        fail('The embedding worker stopped because of an error. Try again.');
      };
      worker.onmessageerror = () => {
        if (this.active !== active) return;
        fail('The embedding worker sent data that could not be read. Try again.');
      };

      try {
        worker.postMessage({ type: 'embed', id, texts, forceBackend });
        armTimer();
      } catch {
        fail('The embedding worker could not start the job. Try again.');
      }
    });
  }
}

/** One shared client for the app. */
export const embeddingClient = new EmbeddingClient();

/** Number of chunks sent to the model in one request. */
export const EMBEDDING_BATCH_SIZE = 16;

export interface DocumentEmbeddingSummary {
  model: string;
  dimensions: number;
  /** Missing when every embedding was reused and the worker did not run. */
  backend?: EmbeddingBackend;
}

export type DocumentEmbeddingOutcome =
  | {
      ok: true;
      result: DocumentEmbeddingSummary;
      /** Number of chunks that have a saved valid embedding. */
      count: number;
      reusedCount: number;
      embeddedCount: number;
    }
  | { ok: false; cancelled: true; savedCount: number }
  | { ok: false; cancelled: false; message: string; savedCount: number };

export interface EmbedChunksOptions extends EmbedOptions {
  /** Chunks sent to the worker in one request. Default is 16. */
  batchSize?: number;
  /**
   * Reuse saved valid embeddings for chunks that have one. Default is true.
   * Set to false for an explicit regenerate action.
   */
  reuseExisting?: boolean;
  /** Client to use instead of the shared app client. Used for tests. */
  client?: EmbeddingClient;
}

function isValidSavedEmbedding(embedding: ChunkEmbedding): boolean {
  return (
    embedding.model === EMBEDDING_MODEL_ID &&
    embedding.dimensions === EMBEDDING_DIMENSIONS &&
    embedding.vector instanceof Float32Array &&
    embedding.vector.length === EMBEDDING_DIMENSIONS
  );
}

/**
 * Create embeddings for all chunks of one document and save them in IndexedDB.
 * Work runs in small batches. Each finished batch is saved at once, so a crash,
 * cancel or storage error keeps completed work. A retry skips chunks that
 * already have a valid saved embedding. Old embeddings of the document are
 * kept until they are replaced or removed as stale.
 */
export async function embedChunksForDocument(
  documentId: string,
  chunks: TextChunk[],
  options: EmbedChunksOptions = {},
): Promise<DocumentEmbeddingOutcome> {
  if (chunks.length === 0) {
    return {
      ok: false,
      cancelled: false,
      message: 'This document has no chunks to embed.',
      savedCount: 0,
    };
  }
  if (options.signal?.aborted) {
    return { ok: false, cancelled: true, savedCount: 0 };
  }

  const chunkIds = new Set(chunks.map((chunk) => chunk.id));
  const reuseExisting = options.reuseExisting !== false;
  const existingByChunk = new Map<string, ChunkEmbedding>();

  if (reuseExisting) {
    try {
      const existing = await getChunkEmbeddings(documentId);
      for (const embedding of existing) {
        if (!chunkIds.has(embedding.chunkId)) continue;
        if (!isValidSavedEmbedding(embedding)) continue;
        existingByChunk.set(embedding.chunkId, embedding);
      }
    } catch (error) {
      return {
        ok: false,
        cancelled: false,
        savedCount: 0,
        message: describeStorageError(
          error,
          'Saved embeddings could not be read from this browser. Try again.',
        ),
      };
    }
  }

  const reusedCount = existingByChunk.size;
  let savedCount = reusedCount;
  const pending = chunks.filter((chunk) => !existingByChunk.has(chunk.id));

  if (pending.length === 0) {
    options.onProgress?.({
      stage: 'embedding',
      done: 0,
      total: chunks.length,
      message: `All ${chunks.length} embeddings are already saved`,
    });
    try {
      await deleteEmbeddingsNotIn(documentId, chunkIds);
    } catch {
      // The current embeddings are complete and stay usable.
    }
    return {
      ok: true,
      result: { model: EMBEDDING_MODEL_ID, dimensions: EMBEDDING_DIMENSIONS },
      count: chunks.length,
      reusedCount,
      embeddedCount: 0,
    };
  }

  if (reusedCount > 0) {
    options.onProgress?.({
      stage: 'embedding',
      done: 0,
      total: chunks.length,
      message: `Reusing ${reusedCount} saved embeddings. ${pending.length} chunks left.`,
    });
  }

  const batchSize = Math.max(1, Math.min(64, Math.trunc(options.batchSize ?? EMBEDDING_BATCH_SIZE)));
  let lastModel = EMBEDDING_MODEL_ID;
  let lastDimensions = EMBEDDING_DIMENSIONS;
  let lastBackend: EmbeddingBackend | undefined;

  for (let start = 0; start < pending.length; start += batchSize) {
    if (options.signal?.aborted) {
      return { ok: false, cancelled: true, savedCount };
    }
    const batch = pending.slice(start, start + batchSize);

    // Reuse the vector for identical text inside one batch.
    const uniqueTexts: string[] = [];
    const uniqueIndex = new Map<string, number>();
    const positions: number[] = [];
    for (const chunk of batch) {
      const key = (typeof chunk.text === 'string' ? chunk.text : '').trim();
      let index = uniqueIndex.get(key);
      if (index === undefined) {
        index = uniqueTexts.length;
        uniqueIndex.set(key, index);
        uniqueTexts.push(key);
      }
      positions.push(index);
    }

    const client = options.client ?? embeddingClient;
    let result: EmbedResult;
    try {
      result = await client.embed(uniqueTexts, {
        maxAttempts: options.maxAttempts,
        forceBackend: options.forceBackend,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        onProgress: (progress) => {
          if (progress.stage !== 'embedding') {
            options.onProgress?.(progress);
            return;
          }
          if (progress.done > 0 && progress.total > 0) {
            const doneInBatch = Math.max(
              1,
              Math.round((progress.done / progress.total) * batch.length),
            );
            const done = Math.min(chunks.length, savedCount + doneInBatch);
            options.onProgress?.({
              stage: 'embedding',
              done,
              total: chunks.length,
              message: `Creating embeddings: chunk ${done} of ${chunks.length}`,
            });
          } else {
            options.onProgress?.({
              stage: 'embedding',
              done: 0,
              total: chunks.length,
              message: progress.message,
            });
          }
        },
      });
    } catch (error) {
      if (error instanceof EmbeddingCancelledError) {
        return { ok: false, cancelled: true, savedCount };
      }
      const base =
        error instanceof EmbeddingError
          ? error.message
          : 'The embedding model failed. Try again.';
      const newSaved = savedCount - reusedCount;
      const note =
        newSaved > 0
          ? ` ${newSaved} of ${pending.length} new embeddings were saved. Retry continues from the saved chunks.`
          : '';
      return { ok: false, cancelled: false, savedCount, message: `${base}${note}` };
    }

    notifyModelCacheChanged();
    const createdAt = new Date().toISOString();
    const records: ChunkEmbedding[] = batch.map((chunk, index) => ({
      chunkId: chunk.id,
      documentId,
      chunkIndex: chunk.index,
      model: result.model,
      dimensions: result.dimensions,
      vector: result.vectors[positions[index]],
      createdAt,
    }));

    try {
      await saveChunkEmbeddings(records);
    } catch (error) {
      const base = describeStorageError(
        error,
        'The embeddings could not be saved in this browser. Browser storage may be full.',
      );
      const newSaved = savedCount - reusedCount;
      const note =
        newSaved > 0
          ? ` Saved embeddings from earlier chunks are kept (${newSaved} of ${pending.length} new). Retry after you free space.`
          : ' Retry after you free space.';
      return { ok: false, cancelled: false, savedCount, message: `${base}${note}` };
    }

    lastModel = result.model;
    lastDimensions = result.dimensions;
    lastBackend = result.backend;
    savedCount += batch.length;
    options.onProgress?.({
      stage: 'embedding',
      done: savedCount,
      total: chunks.length,
      message: `Saved ${savedCount} of ${chunks.length} embeddings`,
    });
  }

  try {
    await deleteEmbeddingsNotIn(documentId, chunkIds);
  } catch {
    // Existing saved embeddings stay usable.
  }

  return {
    ok: true,
    result: { model: lastModel, dimensions: lastDimensions, backend: lastBackend },
    count: chunks.length,
    reusedCount,
    embeddedCount: savedCount - reusedCount,
  };
}

export { EMBEDDING_MODEL_ID };
