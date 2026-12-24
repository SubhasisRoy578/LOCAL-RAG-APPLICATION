/**
 * Checks which model files are saved in this browser.
 * Model files live in the browser Cache API cache that transformers.js uses.
 * A model is reported as downloaded only when the config, tokenizer files and
 * at least one ONNX weight file are in that cache.
 */
export const MODEL_CACHE_NAME = 'transformers-cache';
export const MODEL_REMOTE_BASE = 'https://huggingface.co';
export const MODEL_CACHE_CHANGED_EVENT = 'localrag:model-cache-changed';

const REQUIRED_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json'];
const WEIGHTS_LABEL = 'ONNX model weights';

export type ModelCacheState = 'downloaded' | 'partial' | 'missing' | 'unsupported';

export interface ModelCacheStatus {
  modelId: string;
  modelName: string;
  state: ModelCacheState;
  /** File names found in this browser's model cache. */
  cachedFiles: string[];
  /** Required files that are still missing. */
  missingFiles: string[];
  /** Sum of saved response sizes when the browser reports them. */
  bytes: number;
  checkedAt: string;
}

/** Cache key that transformers.js uses for one model file. */
export function modelFileUrl(modelId: string, filename: string): string {
  return `${MODEL_REMOTE_BASE}/${modelId}/resolve/main/${filename}`;
}

/** File name part of a cached model file URL, or null for other URLs. */
export function modelFileName(modelId: string, url: string): string | null {
  const prefix = `${MODEL_REMOTE_BASE}/${modelId}/resolve/`;
  if (!url.startsWith(prefix)) return null;
  // Skip the revision part, for example "main/onnx/model.onnx".
  const rest = url.slice(prefix.length);
  const slash = rest.indexOf('/');
  if (slash === -1) return null;
  return rest.slice(slash + 1);
}

export interface ModelFileAnalysis {
  state: Exclude<ModelCacheState, 'unsupported'>;
  cachedFiles: string[];
  missingFiles: string[];
}

/** Decide the cache state from the cached file names of one model. */
export function analyzeModelFiles(urls: string[], modelId: string): ModelFileAnalysis {
  const cachedFiles: string[] = [];
  for (const url of urls) {
    const name = modelFileName(modelId, url);
    if (name && !cachedFiles.includes(name)) cachedFiles.push(name);
  }
  cachedFiles.sort();

  const missingFiles = REQUIRED_FILES.filter((name) => !cachedFiles.includes(name));
  const hasWeights = cachedFiles.some((name) => name.toLowerCase().endsWith('.onnx'));
  if (!hasWeights) missingFiles.push(WEIGHTS_LABEL);

  const state: ModelFileAnalysis['state'] =
    missingFiles.length === 0 ? 'downloaded' : cachedFiles.length > 0 ? 'partial' : 'missing';
  return { state, cachedFiles, missingFiles };
}

/** Read the browser model cache for one Hugging Face model. */
export async function getModelCacheStatus(
  modelId: string,
  modelName: string,
): Promise<ModelCacheStatus> {
  const checkedAt = new Date().toISOString();
  if (typeof caches === 'undefined') {
    return {
      modelId,
      modelName,
      state: 'unsupported',
      cachedFiles: [],
      missingFiles: [...REQUIRED_FILES, WEIGHTS_LABEL],
      bytes: 0,
      checkedAt,
    };
  }

  let cache: Cache;
  try {
    cache = await caches.open(MODEL_CACHE_NAME);
  } catch {
    return {
      modelId,
      modelName,
      state: 'unsupported',
      cachedFiles: [],
      missingFiles: [...REQUIRED_FILES, WEIGHTS_LABEL],
      bytes: 0,
      checkedAt,
    };
  }

  let requests: readonly Request[];
  try {
    requests = await cache.keys();
  } catch {
    return {
      modelId,
      modelName,
      state: 'unsupported',
      cachedFiles: [],
      missingFiles: [...REQUIRED_FILES, WEIGHTS_LABEL],
      bytes: 0,
      checkedAt,
    };
  }
  const urls = requests.map((request) => request.url);
  const analysis = analyzeModelFiles(urls, modelId);

  let bytes = 0;
  for (const request of requests) {
    if (modelFileName(modelId, request.url) === null) continue;
    try {
      const response = await cache.match(request);
      const length = response?.headers.get('content-length');
      const parsed = length ? Number(length) : 0;
      if (Number.isFinite(parsed) && parsed > 0) bytes += parsed;
    } catch {
      // The size is optional information.
    }
  }

  return {
    modelId,
    modelName,
    state: analysis.state,
    cachedFiles: analysis.cachedFiles,
    missingFiles: analysis.missingFiles,
    bytes,
    checkedAt,
  };
}

/** Remove all saved model files and runtime cache from this browser. */
export async function deleteModelCache(): Promise<{ ok: boolean; error?: string }> {
  if (typeof caches === 'undefined') {
    return { ok: false, error: 'This browser does not give access to the model cache.' };
  }
  try {
    await caches.delete(MODEL_CACHE_NAME);
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: 'The downloaded model files could not be removed from this browser. Try again.',
    };
  }
}

/** True only when the model files needed offline are in the browser cache. */
export async function isModelDownloaded(modelId: string, modelName: string): Promise<boolean> {
  const status = await getModelCacheStatus(modelId, modelName);
  return status.state === 'downloaded';
}

/** Tell open pages that a model download finished or failed. */
export function notifyModelCacheChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(MODEL_CACHE_CHANGED_EVENT));
}

export function modelStateLabel(state: ModelCacheState): string {
  switch (state) {
    case 'downloaded':
      return 'Saved for offline use';
    case 'partial':
      return 'Download incomplete';
    case 'missing':
      return 'Not downloaded';
    case 'unsupported':
      return 'Not available in this browser';
  }
}
