import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EmbeddingCancelledError,
  EmbeddingClient,
  EmbeddingError,
  WORKER_UNSUPPORTED_MESSAGE,
  embedChunksForDocument,
  type EmbeddingWorker,
} from '@/lib/embeddings';
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL_ID,
  type EmbedRequest,
  type EmbedWorkerMessage,
} from '@/lib/embeddingConfig';
import { clearAllContent, getChunkEmbeddings, saveChunkEmbeddings } from '@/lib/db';
import type { ChunkEmbedding, TextChunk } from '@/types';

function vector(fill = 0.5, dimensions = EMBEDDING_DIMENSIONS): Float32Array {
  return new Float32Array(dimensions).fill(fill);
}

function chunk(documentId: string, index: number, text: string): TextChunk {
  return {
    id: `${documentId}:${index}`,
    documentId,
    documentName: `${documentId}.txt`,
    page: 1,
    index,
    start: index * 10,
    end: index * 10 + text.length,
    text,
  };
}

class FakeWorker implements EmbeddingWorker {
  posted: EmbedRequest[] = [];
  terminated = false;
  onmessage: ((event: MessageEvent<EmbedWorkerMessage>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  handler: ((request: EmbedRequest) => void) | null = null;

  postMessage(message: EmbedRequest): void {
    this.posted.push(message);
    this.handler?.(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  emit(message: EmbedWorkerMessage): void {
    this.onmessage?.({ data: message } as MessageEvent<EmbedWorkerMessage>);
  }
}

function resultMessage(
  request: EmbedRequest,
  overrides: Partial<Extract<EmbedWorkerMessage, { type: 'result' }>> = {},
): EmbedWorkerMessage {
  return {
    type: 'result',
    id: request.id,
    vectors: request.texts.map(() => vector()),
    dimensions: EMBEDDING_DIMENSIONS,
    backend: 'wasm',
    model: EMBEDDING_MODEL_ID,
    ...overrides,
  };
}

function fakeClient(
  embed: (texts: string[], options?: { signal?: AbortSignal }) => Promise<{
    vectors: Float32Array[];
    dimensions: number;
    backend: 'wasm' | 'webgpu';
    model: string;
    attempts: number;
  }>,
) {
  return {
    embed: vi.fn((texts: string[], options?: { signal?: AbortSignal }) => embed(texts, options)),
  } as unknown as EmbeddingClient & {
    embed: ReturnType<typeof vi.fn>;
  };
}

describe('EmbeddingClient worker protocol', () => {
  it('returns validated vectors and maps worker progress', async () => {
    let worker!: FakeWorker;
    const client = new EmbeddingClient(() => {
      worker = new FakeWorker();
      worker.handler = (request) => {
        queueMicrotask(() => {
          worker.emit({
            type: 'download',
            id: request.id,
            percent: 40,
            message: 'Downloading model: 40%',
          });
          worker.emit({
            type: 'loading',
            id: request.id,
            backend: 'wasm',
            message: 'Loading model',
          });
          worker.emit({
            type: 'progress',
            id: request.id,
            done: 1,
            total: 2,
          });
          worker.emit(
            resultMessage(request, {
              vectors: [vector(0.25), vector(0.75)],
              backend: 'webgpu',
            }),
          );
        });
      };
      return worker;
    });

    const progress: string[] = [];
    const result = await client.embed(['first', 'second'], {
      onProgress: (event) => progress.push(event.stage),
    });

    expect(result.vectors).toHaveLength(2);
    expect(result.vectors[0][0]).toBeCloseTo(0.25);
    expect(result.vectors[1][0]).toBeCloseTo(0.75);
    expect(result.backend).toBe('webgpu');
    expect(result.attempts).toBe(1);
    expect(result.dimensions).toBe(EMBEDDING_DIMENSIONS);
    expect(progress).toEqual(['download', 'loading', 'embedding']);
    expect(worker.posted[0]).toMatchObject({ type: 'embed', texts: ['first', 'second'] });
    expect(worker.terminated).toBe(false);
  });

  it('rejects invalid vectors and messages', async () => {
    const cases: EmbedWorkerMessage[] = [
      resultMessage({ type: 'embed', id: 1, texts: ['x'] }, { vectors: [] }),
      resultMessage({ type: 'embed', id: 1, texts: ['x'] }, { dimensions: 128 }),
      resultMessage({ type: 'embed', id: 1, texts: ['x'] }, { vectors: [vector(0.5, 10)] }),
    ];
    for (const badMessage of cases) {
      const client = new EmbeddingClient(() => {
        const worker = new FakeWorker();
        worker.handler = () => queueMicrotask(() => worker.emit(badMessage));
        return worker;
      });
      await expect(client.embed(['x'], { maxAttempts: 1 })).rejects.toBeInstanceOf(
        EmbeddingError,
      );
    }
  });

  it('rejects non-finite vector values', async () => {
    const client = new EmbeddingClient(() => {
      const worker = new FakeWorker();
      worker.handler = (request) => {
        const bad = vector();
        bad[1] = Number.NaN;
        queueMicrotask(() => worker.emit(resultMessage(request, { vectors: [bad] })));
      };
      return worker;
    });
    await expect(client.embed(['x'], { maxAttempts: 1 })).rejects.toThrow('invalid value');
  });

  it('retries with a new worker after a worker failure', async () => {
    const workers: FakeWorker[] = [];
    const client = new EmbeddingClient(() => {
      const worker = new FakeWorker();
      const attempt = workers.length;
      worker.handler = (request) => {
        queueMicrotask(() => {
          if (attempt === 0) {
            worker.emit({ type: 'error', id: request.id, message: 'model crashed' });
          } else {
            worker.emit(resultMessage(request));
          }
        });
      };
      workers.push(worker);
      return worker;
    });

    const progress: string[] = [];
    const result = await client.embed(['hello'], {
      maxAttempts: 2,
      onProgress: (event) => progress.push(event.stage),
    });

    expect(result.attempts).toBe(2);
    expect(workers).toHaveLength(2);
    expect(workers[0].terminated).toBe(true);
    expect(workers[1].terminated).toBe(false);
    expect(progress).toContain('retrying');
  });

  it('stops a silent worker after the timeout and tries again', async () => {
    const workers: FakeWorker[] = [];
    const client = new EmbeddingClient(() => {
      const worker = new FakeWorker();
      const attempt = workers.length;
      worker.handler = (request) => {
        if (attempt > 0) {
          queueMicrotask(() => worker.emit(resultMessage(request)));
        }
      };
      workers.push(worker);
      return worker;
    });

    const result = await client.embed(['hello'], {
      timeoutMs: 15,
      maxAttempts: 2,
    });
    expect(result.attempts).toBe(2);
    expect(workers[0].terminated).toBe(true);
  });

  it('rejects the promise on timeout when no retry is allowed', async () => {
    const client = new EmbeddingClient(() => new FakeWorker());
    await expect(
      client.embed(['hello'], { timeoutMs: 10, maxAttempts: 1 }),
    ).rejects.toThrow('stopped responding');
  });

  it('cancels an active job, terminates the worker and can run again', async () => {
    const workers: FakeWorker[] = [];
    const client = new EmbeddingClient(() => {
      const worker = new FakeWorker();
      const attempt = workers.length;
      worker.handler = (request) => {
        if (attempt > 0) queueMicrotask(() => worker.emit(resultMessage(request)));
      };
      workers.push(worker);
      return worker;
    });

    const pending = client.embed(['slow']);
    expect(client.isBusy).toBe(true);
    await expect(client.embed(['second'])).rejects.toThrow('already being created');
    client.cancel();
    await expect(pending).rejects.toBeInstanceOf(EmbeddingCancelledError);
    expect(workers[0].terminated).toBe(true);
    expect(client.isBusy).toBe(false);

    const result = await client.embed(['now fast']);
    expect(result.vectors).toHaveLength(1);
    expect(workers).toHaveLength(2);
  });

  it('cancels when the abort signal fires', async () => {
    const client = new EmbeddingClient(() => new FakeWorker());
    const controller = new AbortController();
    const pending = client.embed(['slow'], { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(EmbeddingCancelledError);
    await expect(
      client.embed(['x'], { signal: controller.signal }),
    ).rejects.toBeInstanceOf(EmbeddingCancelledError);
  });

  it('reports a worker that cannot start', async () => {
    const client = new EmbeddingClient(() => {
      throw new Error('blocked');
    });
    await expect(client.embed(['hello'], { maxAttempts: 1 })).rejects.toThrow(
      'embedding worker could not start',
    );
  });

  it('explains when background workers are unsupported', async () => {
    vi.stubGlobal('Worker', undefined);
    try {
      const client = new EmbeddingClient();
      await expect(client.embed(['hello'])).rejects.toThrow(WORKER_UNSUPPORTED_MESSAGE);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('embedChunksForDocument persistence', () => {
  beforeEach(async () => {
    await clearAllContent();
  });

  it('embeds chunks in batches and stores valid vectors', async () => {
    const chunks = [chunk('doc', 0, 'first'), chunk('doc', 1, 'second'), chunk('doc', 2, 'third')];
    const client = fakeClient(async (texts) => ({
      vectors: texts.map((text) => vector(text.length / 10)),
      dimensions: EMBEDDING_DIMENSIONS,
      backend: 'wasm',
      model: EMBEDDING_MODEL_ID,
      attempts: 1,
    }));

    const progress: number[] = [];
    const outcome = await embedChunksForDocument('doc', chunks, {
      client,
      batchSize: 2,
      onProgress: (event) => {
        if (event.stage === 'embedding') progress.push(event.done);
      },
    });

    expect(outcome).toMatchObject({
      ok: true,
      count: 3,
      reusedCount: 0,
      embeddedCount: 3,
    });
    if (!outcome.ok) throw new Error('expected success');
    expect(outcome.result.backend).toBe('wasm');
    expect(outcome.result.model).toBe(EMBEDDING_MODEL_ID);
    expect(client.embed).toHaveBeenCalledTimes(2);
    expect(client.embed.mock.calls[0][0]).toEqual(['first', 'second']);
    expect(client.embed.mock.calls[1][0]).toEqual(['third']);
    expect(progress[progress.length - 1]).toBe(3);

    const saved = await getChunkEmbeddings('doc');
    expect(saved).toHaveLength(3);
    expect(saved.map((item) => item.chunkId)).toEqual(['doc:0', 'doc:1', 'doc:2']);
    expect(saved[0].vector).toBeInstanceOf(Float32Array);
    expect(saved[0].vector).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(saved[1].vector[0]).toBeCloseTo(0.6);
  });

  it('embeds identical text in one batch only once and copies the vector', async () => {
    const chunks = [
      chunk('doc', 0, 'same text'),
      chunk('doc', 1, 'same text'),
      chunk('doc', 2, 'other text'),
    ];
    const client = fakeClient(async (texts) => ({
      vectors: texts.map(() => vector(0.4)),
      dimensions: EMBEDDING_DIMENSIONS,
      backend: 'wasm',
      model: EMBEDDING_MODEL_ID,
      attempts: 1,
    }));

    const outcome = await embedChunksForDocument('doc', chunks, { client });
    expect(outcome.ok).toBe(true);
    expect(client.embed).toHaveBeenCalledTimes(1);
    expect(client.embed.mock.calls[0][0]).toEqual(['same text', 'other text']);
    const saved = await getChunkEmbeddings('doc');
    expect(saved).toHaveLength(3);
    expect(saved[0].vector).toEqual(saved[1].vector);
  });

  it('reuses valid saved embeddings and embeds only missing chunks', async () => {
    const existing: ChunkEmbedding = {
      chunkId: 'doc:0',
      documentId: 'doc',
      chunkIndex: 0,
      model: EMBEDDING_MODEL_ID,
      dimensions: EMBEDDING_DIMENSIONS,
      vector: vector(0.25),
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    await saveChunkEmbeddings([existing]);
    const chunks = [chunk('doc', 0, 'first'), chunk('doc', 1, 'second')];
    const client = fakeClient(async (texts) => ({
      vectors: texts.map(() => vector(0.75)),
      dimensions: EMBEDDING_DIMENSIONS,
      backend: 'wasm',
      model: EMBEDDING_MODEL_ID,
      attempts: 1,
    }));

    const outcome = await embedChunksForDocument('doc', chunks, { client });
    expect(outcome).toMatchObject({ ok: true, count: 2, reusedCount: 1, embeddedCount: 1 });
    expect(client.embed).toHaveBeenCalledTimes(1);
    expect(client.embed.mock.calls[0][0]).toEqual(['second']);
    const saved = await getChunkEmbeddings('doc');
    expect(saved[0].vector[0]).toBeCloseTo(0.25);
    expect(saved[1].vector[0]).toBeCloseTo(0.75);
  });

  it('regenerates every vector when reuseExisting is false', async () => {
    await saveChunkEmbeddings([
      {
        chunkId: 'doc:0',
        documentId: 'doc',
        chunkIndex: 0,
        model: EMBEDDING_MODEL_ID,
        dimensions: EMBEDDING_DIMENSIONS,
        vector: vector(0.25),
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
    const chunks = [chunk('doc', 0, 'first')];
    const client = fakeClient(async (texts) => ({
      vectors: texts.map(() => vector(0.9)),
      dimensions: EMBEDDING_DIMENSIONS,
      backend: 'webgpu',
      model: EMBEDDING_MODEL_ID,
      attempts: 1,
    }));

    const outcome = await embedChunksForDocument('doc', chunks, {
      client,
      reuseExisting: false,
    });
    expect(outcome).toMatchObject({ ok: true, reusedCount: 0, embeddedCount: 1 });
    const saved = await getChunkEmbeddings('doc');
    expect(saved[0].vector[0]).toBeCloseTo(0.9);
  });

  it('keeps embeddings from finished batches when a later batch fails', async () => {
    const chunks = [
      chunk('doc', 0, 'one'),
      chunk('doc', 1, 'two'),
      chunk('doc', 2, 'three'),
      chunk('doc', 3, 'four'),
    ];
    let calls = 0;
    const client = fakeClient(async (texts) => {
      calls += 1;
      if (calls === 2) throw new EmbeddingError('model stopped');
      return {
        vectors: texts.map(() => vector(0.3)),
        dimensions: EMBEDDING_DIMENSIONS,
        backend: 'wasm',
        model: EMBEDDING_MODEL_ID,
        attempts: 1,
      };
    });

    const outcome = await embedChunksForDocument('doc', chunks, { client, batchSize: 2 });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error('expected failure');
    expect(outcome.cancelled).toBe(false);
    expect(outcome.savedCount).toBe(2);
    if (!outcome.ok && !outcome.cancelled) {
      expect(outcome.message).toContain('model stopped');
      expect(outcome.message).toContain('2 of 4 new embeddings were saved');
    }
    expect(await getChunkEmbeddings('doc')).toHaveLength(2);
  });

  it('returns a cancelled outcome and keeps saved batches on cancel', async () => {
    const controller = new AbortController();
    const chunks = [chunk('doc', 0, 'one'), chunk('doc', 1, 'two'), chunk('doc', 2, 'three')];
    let calls = 0;
    const client = fakeClient(async (texts) => {
      calls += 1;
      if (calls === 2) {
        controller.abort();
        throw new EmbeddingCancelledError();
      }
      return {
        vectors: texts.map(() => vector(0.3)),
        dimensions: EMBEDDING_DIMENSIONS,
        backend: 'wasm',
        model: EMBEDDING_MODEL_ID,
        attempts: 1,
      };
    });

    const outcome = await embedChunksForDocument('doc', chunks, {
      client,
      batchSize: 2,
      signal: controller.signal,
    });
    expect(outcome).toEqual({ ok: false, cancelled: true, savedCount: 2 });
    expect(await getChunkEmbeddings('doc')).toHaveLength(2);
  });

  it('reports missing chunks and pre-aborted jobs', async () => {
    const client = fakeClient(async () => {
      throw new Error('must not be called');
    });
    await expect(embedChunksForDocument('doc', [], { client })).resolves.toMatchObject({
      ok: false,
      cancelled: false,
      savedCount: 0,
    });
    const controller = new AbortController();
    controller.abort();
    await expect(
      embedChunksForDocument('doc', [chunk('doc', 0, 'one')], {
        client,
        signal: controller.signal,
      }),
    ).resolves.toEqual({ ok: false, cancelled: true, savedCount: 0 });
    expect(client.embed).not.toHaveBeenCalled();
  });

  it('reports storage read failures when saved embeddings cannot be loaded', async () => {
    const chunks = [chunk('doc', 0, 'one')];
    const client = fakeClient(async (texts) => ({
      vectors: texts.map(() => vector(0.3)),
      dimensions: EMBEDDING_DIMENSIONS,
      backend: 'wasm',
      model: EMBEDDING_MODEL_ID,
      attempts: 1,
    }));
    const storage = await import('@/lib/db');
    const spy = vi
      .spyOn(storage, 'getChunkEmbeddings')
      .mockRejectedValueOnce(new Error('disk failed'));
    const outcome = await embedChunksForDocument('doc', chunks, { client });
    expect(outcome).toMatchObject({ ok: false, cancelled: false, savedCount: 0 });
    if (!outcome.ok && !outcome.cancelled) {
      expect(outcome.message).toContain('Saved embeddings could not be read');
    }
    spy.mockRestore();
  });
});
