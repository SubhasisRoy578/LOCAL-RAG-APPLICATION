import { pipeline } from '@huggingface/transformers';
import {
  ANSWER_MODEL_ID,
  ANSWER_MODEL_NAME,
  type AnswerBackend,
  type AnswerChatMessage,
  type AnswerWorkerMessage,
  type GenerateAnswerRequest,
} from '@/lib/answerConfig';
import { configureLocalModelEnvironment } from '@/lib/localModelEnv';

// The model comes from the browser cache or a Hugging Face download.
// Runtime files come from this app. Question text and document sources stay
// in this worker and are never sent to a server.
configureLocalModelEnvironment();

interface WorkerScope {
  postMessage(message: AnswerWorkerMessage): void;
  onmessage: ((event: MessageEvent<GenerateAnswerRequest>) => void) | null;
}

const scope = globalThis as unknown as WorkerScope;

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

async function detectWebGpu(): Promise<boolean> {
  try {
    const gpu = getGpu();
    if (!gpu) return false;
    const adapter = await gpu.requestAdapter();
    return adapter !== null;
  } catch {
    return false;
  }
}

function post(message: AnswerWorkerMessage): void {
  scope.postMessage(message);
}

function createPipeline(
  device: AnswerBackend,
  dtype: 'q4',
  onProgress: (info: unknown) => void,
) {
  return pipeline('text-generation', ANSWER_MODEL_ID, {
    device,
    dtype,
    progress_callback: onProgress,
  });
}

type TextPipeline = Awaited<ReturnType<typeof createPipeline>>;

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
    if (announced && now - lastSentAt < 150 && rounded < 100) return;
    const first = !announced;
    announced = true;
    lastPercent = rounded;
    lastSentAt = now;
    if (first && rounded === 100) {
      post({
        type: 'download',
        id,
        percent: 100,
        message: `Downloading ${ANSWER_MODEL_NAME}: 100%`,
      });
      return;
    }
    post({
      type: 'download',
      id,
      percent: rounded,
      message: `Downloading ${ANSWER_MODEL_NAME}: ${rounded}%`,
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
  generator: TextPipeline;
  backend: AnswerBackend;
}

let loadedModel: LoadedModel | null = null;

async function unloadModel(): Promise<void> {
  const current = loadedModel;
  loadedModel = null;
  if (!current) return;
  try {
    await (
      current.generator as unknown as { dispose?: () => Promise<void> }
    ).dispose?.();
  } catch {
    // The old model is dropped even when it cannot be disposed.
  }
}

async function loadModel(
  forceBackend: AnswerBackend | undefined,
  id: number,
): Promise<LoadedModel> {
  if (loadedModel && (!forceBackend || forceBackend === loadedModel.backend)) {
    return loadedModel;
  }
  if (loadedModel) {
    await unloadModel();
  }

  const loadWasm = async (message: string): Promise<LoadedModel> => {
    post({ type: 'loading', id, message });
    const generator = await createPipeline('wasm', 'q4', createDownloadHandler(id));
    loadedModel = { generator, backend: 'wasm' };
    return loadedModel;
  };

  if (forceBackend === 'wasm') {
    return loadWasm('Loading the local answer model in WASM');
  }

  if (await detectWebGpu()) {
    post({ type: 'loading', id, message: 'Loading the local answer model in WebGPU' });
    try {
      const generator = await createPipeline('webgpu', 'q4', createDownloadHandler(id));
      loadedModel = { generator, backend: 'webgpu' };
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

function extractGeneratedText(output: unknown): string {
  const list = Array.isArray(output) ? output : [output];
  const first = list[0] as { generated_text?: unknown } | undefined;
  const generated = first?.generated_text;
  let text = '';
  if (typeof generated === 'string') {
    text = generated;
  } else if (Array.isArray(generated)) {
    const last = generated[generated.length - 1] as { content?: unknown } | undefined;
    if (last && typeof last.content === 'string') text = last.content;
  }
  const cleaned = text.trim();
  if (!cleaned) {
    throw new FriendlyError('The local answer model did not return an answer.');
  }
  return cleaned;
}

function describeError(error: unknown): string {
  if (error instanceof FriendlyError) return error.message;
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const lower = message.toLowerCase();
  if (/webgpu|requestadapter|gpudevice|shader|device lost/.test(lower)) {
    return 'WebGPU could not run the local answer model. Try again.';
  }
  if (/out of memory|memory access|allocation|rangeerror|bad_alloc|aborted/.test(lower)) {
    return 'There is not enough memory to run the local answer model. Close other tabs and try again.';
  }
  if (
    /fetch|network|failed to load|load failed|enotfound|econn|timeout|timed out|http|404|403|401|500|503/.test(
      lower,
    )
  ) {
    return 'The local answer model could not be downloaded. Check your internet connection and try again.';
  }
  if (/dtype|unsupported|not supported|not implemented/.test(lower)) {
    return 'This browser does not support the local answer model. Use a current version of Chrome, Edge or Firefox.';
  }
  if (message && message.length <= 160) {
    return `The local answer model failed: ${message}`;
  }
  return 'The local answer model failed. Try again.';
}

async function handleGenerate(request: GenerateAnswerRequest): Promise<void> {
  const { id } = request;
  try {
    const messages: AnswerChatMessage[] = Array.isArray(request.messages)
      ? request.messages
      : [];
    if (messages.length === 0) {
      throw new FriendlyError('There is no prompt for the local answer model.');
    }

    const { generator, backend } = await loadModel(request.forceBackend, id);
    post({
      type: 'generating',
      id,
      message:
        backend === 'webgpu'
          ? 'Writing an answer on WebGPU with the local model'
          : 'Writing an answer on WASM with the local model',
    });

    const maxNewTokens = Math.max(
      16,
      Math.min(512, Math.trunc(request.maxNewTokens || 220)),
    );
    const output = (await generator(messages, {
      max_new_tokens: maxNewTokens,
      do_sample: false,
      return_full_text: false,
    })) as unknown;
    const text = extractGeneratedText(output);
    post({ type: 'result', id, text, backend });
  } catch (error) {
    post({ type: 'error', id, message: describeError(error) });
  }
}

let chain: Promise<void> = Promise.resolve();

scope.onmessage = (event) => {
  const request = event.data;
  if (!request || request.type !== 'generate') return;
  // Run one request at a time so the model is not used by two jobs at once.
  chain = chain
    .then(() => handleGenerate(request))
    .catch(() => {
      // handleGenerate reports its own errors.
    });
};
