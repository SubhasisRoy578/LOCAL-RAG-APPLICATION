import { pipeline } from '@huggingface/transformers';
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL_ID,
  EMBEDDING_MODEL_NAME,
  type EmbedRequest,
  type EmbedWorkerMessage,
  type EmbeddingBackend,
} from '@/lib/embeddingConfig';
import { configureLocalModelEnvironment } from '@/lib/localModelEnv';

// The model comes from the browser cache or a Hugging Face download.
// Runtime files come from this app. Document text stays in this worker and
// is never sent over the network.
configureLocalModelEnvironment();

interface WorkerScope {
  postMessage(message: EmbedWorkerMessage, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<EmbedRequest>) => void) | null;
}

const scope = globalThis as unknown as WorkerScope;

/** An error with a message that is safe to show to the user. */
class FriendlyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FriendlyError';
  }
}

interface GpuAdapterLike {
  features?: { has?(feature: string): boolean };
}

interface GpuLike {
  requestAdapter(): Promise<GpuAdapterLike | null>;
}

function getGpu(): GpuLike | null {
  try {
    const nav = (globalThis as { navigator?: { gpu?: GpuLike } }).navigator;
    return nav?.gpu ?? null;
  } catch {
    return null;
  }
}

async function detectWebGpu(): Promise<{ fp16: boolean } | null> {
  try {
    const gpu = getGpu();
    if (!gpu) return null;
    const adapter = await gpu.requestAdapter();
    if (!adapter) return null;
    const fp16 = adapter.features?.has?.('shader-f16') ?? false;
    return { fp16 };
  } catch {
    return null;
  }
}

function post(message: EmbedWorkerMessage, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    scope.postMessage(message, transfer);
  } else {
    scope.postMessage(message);
  }
}

function createPipeline(
  device: 'webgpu' | 'wasm',
  dtype: 'fp16' | 'fp32' | 'q8',
  onProgress: (info: unknown) => void,
) {
  return pipeline('feature-extraction', EMBEDDING_MODEL_ID, {
    device,
    dtype,
    progress_callback: onProgress,
  });
}

type FeaturePipeline = Awaited<ReturnType<typeof createPipeline>>;

/** Turn model download events into one progress percent. */
function createDownloadHandler(id: number): (info: unknown) => void {
  const files = new Map<string, { loaded: number; total: number }>();
  let announced = false;
  let lastPercent = -1;
  let lastSentAt = 0;

  const send = (percent: number) => {
    const rounded = Math.round(Math.max(0, Math.min(100, percent)));
    if (rounded === lastPercent) return;
    const now = Date.now();
    if (announced && now - lastSentAt < 120 && rounded < 100) return;
    const first = !announced;
    announced = true;
    lastPercent = rounded;
    lastSentAt = now;
    if (first && rounded === 100) {
      post({
        type: 'download',
        id,
        percent: 100,
        message: `Downloading ${EMBEDDING_MODEL_NAME}: 100%`,
      });
      return;
    }
    post({
      type: 'download',
      id,
      percent: rounded,
      message: `Downloading ${EMBEDDING_MODEL_NAME}: ${rounded}%`,
    });
  };

  return (info: unknown) => {
    if (!info || typeof info !== 'object') return;
    const event = info as {
      status?: string;
      file?: string;
      progress?: number;
      loaded?: number;
      total?: number;
    };
    if (event.status === 'progress_total') {
      if (typeof event.progress === 'number' && Number.isFinite(event.progress)) {
        send(event.progress);
      }
      return;
    }
    if (event.status === 'progress') {
      if (
        typeof event.file !== 'string' ||
        typeof event.loaded !== 'number' ||
        typeof event.total !== 'number' ||
        event.total <= 0
      ) {
        return;
      }
      files.set(event.file, { loaded: event.loaded, total: event.total });
      let loaded = 0;
      let total = 0;
      for (const file of files.values()) {
        loaded += file.loaded;
        total += file.total;
      }
      if (total > 0) send((loaded / total) * 100);
    }
  };
}

interface LoadedModel {
  extractor: FeaturePipeline;
  backend: EmbeddingBackend;
}

let loadedModel: LoadedModel | null = null;

async function unloadModel(): Promise<void> {
  const current = loadedModel;
  loadedModel = null;
  if (!current) return;
  try {
    await (
      current.extractor as unknown as { dispose?: () => Promise<void> }
    ).dispose?.();
  } catch {
    // The old model is dropped even when it cannot be disposed.
  }
}

async function loadModel(
  forceBackend: EmbeddingBackend | undefined,
  id: number,
): Promise<LoadedModel> {
  if (loadedModel && (!forceBackend || forceBackend === loadedModel.backend)) {
    return loadedModel;
  }
  if (loadedModel) {
    await unloadModel();
  }

  const loadWasm = async (message: string): Promise<LoadedModel> => {
    post({ type: 'loading', id, backend: 'wasm', message });
    const extractor = await createPipeline('wasm', 'q8', createDownloadHandler(id));
    loadedModel = { extractor, backend: 'wasm' };
    return loadedModel;
  };

  if (forceBackend === 'wasm') {
    return loadWasm('Loading the embedding model in WASM');
  }

  const gpu = await detectWebGpu();
  if (gpu) {
    post({ type: 'loading', id, backend: 'webgpu', message: 'Loading the embedding model in WebGPU' });
    try {
      const extractor = await createPipeline(
        'webgpu',
        gpu.fp16 ? 'fp16' : 'fp32',
        createDownloadHandler(id),
      );
      loadedModel = { extractor, backend: 'webgpu' };
      return loadedModel;
    } catch (error) {
      if (forceBackend === 'webgpu') throw error;
      // WebGPU can fail on some drivers or when the model file is missing.
      // The WASM path below is the fallback.
    }
  } else if (forceBackend === 'webgpu') {
    throw new FriendlyError('WebGPU is not available in this browser.');
  }

  return loadWasm('WebGPU is not available or could not start the model. Loading in WASM');
}

function validateOutput(output: unknown): Float32Array {
  const tensor = output as { dims?: unknown; data?: unknown } | null;
  const dims = Array.isArray(tensor?.dims) ? (tensor.dims as number[]) : null;
  const raw = tensor?.data;
  if (!dims || !raw) {
    throw new FriendlyError('The embedding model did not return a result.');
  }
  if (dims.length !== 2 || dims[1] !== EMBEDDING_DIMENSIONS) {
    throw new FriendlyError(
      `The embedding model returned ${dims.join(' x ')} values instead of one ${EMBEDDING_DIMENSIONS}-value vector.`,
    );
  }
  const vector =
    raw instanceof Float32Array
      ? new Float32Array(raw)
      : Float32Array.from(raw as ArrayLike<number>);
  if (vector.length !== EMBEDDING_DIMENSIONS) {
    throw new FriendlyError('The embedding model returned a vector with a wrong size.');
  }
  for (const value of vector) {
    if (!Number.isFinite(value)) {
      throw new FriendlyError('The embedding model returned an invalid value.');
    }
  }
  return vector;
}

function describeError(error: unknown): string {
  if (error instanceof FriendlyError) return error.message;
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const lower = message.toLowerCase();
  if (/webgpu|requestadapter|gpudevice|shader|device lost/.test(lower)) {
    return 'WebGPU could not run the embedding model. Try again.';
  }
  if (/out of memory|memory access|allocation|rangeerror|bad_alloc|aborted/.test(lower)) {
    return 'There is not enough memory to create embeddings. Close other tabs and try again.';
  }
  if (
    /fetch|network|failed to load|load failed|enotfound|econn|timeout|timed out|http|404|403|401|500|503/.test(
      lower,
    )
  ) {
    return 'The embedding model could not be downloaded. Check your internet connection and try again.';
  }
  if (/dtype|unsupported|not supported|not implemented/.test(lower)) {
    return 'This browser does not support the embedding model. Use a current version of Chrome, Edge or Firefox.';
  }
  if (message && message.length <= 160) {
    return `Creating embeddings failed: ${message}`;
  }
  return 'Creating embeddings failed. Try again.';
}

async function handleEmbed(request: EmbedRequest): Promise<void> {
  const { id } = request;
  try {
    const texts = Array.isArray(request.texts)
      ? request.texts.map((text) => (typeof text === 'string' ? text : ''))
      : [];
    if (texts.length === 0) {
      throw new FriendlyError('There is no text to embed.');
    }

    const { extractor, backend } = await loadModel(request.forceBackend, id);
    post({
      type: 'embedding',
      id,
      backend,
      message: backend === 'webgpu' ? 'Creating embeddings on WebGPU' : 'Creating embeddings on WASM',
    });

    const vectors: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += 1) {
      const text = texts[i].trim();
      const output = await extractor(text.length > 0 ? text : ' ', {
        pooling: 'mean',
        normalize: true,
      });
      vectors.push(validateOutput(output));
      post({ type: 'progress', id, done: i + 1, total: texts.length });
    }

    const transfer = vectors.map((vector) => vector.buffer as ArrayBuffer);
    post(
      {
        type: 'result',
        id,
        vectors,
        dimensions: EMBEDDING_DIMENSIONS,
        backend,
        model: EMBEDDING_MODEL_ID,
      },
      transfer,
    );
  } catch (error) {
    post({ type: 'error', id, message: describeError(error) });
  }
}

let chain: Promise<void> = Promise.resolve();

scope.onmessage = (event) => {
  const request = event.data;
  if (!request || request.type !== 'embed') return;
  // Run one request at a time so the model is not used by two jobs at once.
  chain = chain
    .then(() => handleEmbed(request))
    .catch(() => {
      // handleEmbed reports its own errors.
    });
};
