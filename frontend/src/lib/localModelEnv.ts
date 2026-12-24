import { env, LogLevel } from '@huggingface/transformers';
import ortWasmFactoryUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasmBinaryUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';

/** Only model files from this host are allowed on the network. */
export const MODEL_REMOTE_ORIGIN = 'https://huggingface.co';

const nativeFetch = globalThis.fetch.bind(globalThis);

function isAllowedModelRequest(input: string): boolean {
  let url: URL;
  try {
    url = new URL(input, self.location.href);
  } catch {
    return false;
  }
  if (url.origin === self.location.origin) return true;
  return url.protocol === 'https:' && url.hostname === 'huggingface.co';
}

/**
 * Configure the local model runtime for both workers.
 * Runtime files come from this app's own build. Model files are downloaded
 * only from huggingface.co when they are not saved in the browser cache.
 * All other network requests from the model library are blocked.
 */
export function configureLocalModelEnvironment(): void {
  env.allowLocalModels = false;
  env.allowRemoteModels = true;
  env.remoteHost = `${MODEL_REMOTE_ORIGIN}/`;
  env.remotePathTemplate = '{model}/resolve/{revision}/';
  env.useBrowserCache = true;
  env.useWasmCache = true;
  env.logLevel = LogLevel.ERROR;

  const wasm = env.backends.onnx.wasm;
  if (wasm) {
    wasm.wasmPaths = {
      mjs: ortWasmFactoryUrl,
      wasm: ortWasmBinaryUrl,
    };
  }

  env.fetch = (input, init) => {
    const raw: unknown = input;
    const url =
      typeof raw === 'string'
        ? raw
        : raw instanceof URL
          ? raw.href
          : typeof raw === 'object' && raw !== null && 'url' in raw
            ? String((raw as { url: unknown }).url)
            : '';
    if (!isAllowedModelRequest(url)) {
      throw new Error('A network request was blocked because the host is not allowed.');
    }
    return nativeFetch(input, init);
  };
}
