import type { EmbeddingBackend } from '@/types';

export type { EmbeddingBackend };

/** Hugging Face repository of the embedding model. */
export const EMBEDDING_MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
/** Short model name shown in the interface. */
export const EMBEDDING_MODEL_NAME = 'all-MiniLM-L6-v2';
/** Number of values in one embedding vector. */
export const EMBEDDING_DIMENSIONS = 384;

export interface EmbedRequest {
  type: 'embed';
  id: number;
  texts: string[];
  /** Use a fixed backend instead of automatic selection. Used for testing WASM. */
  forceBackend?: EmbeddingBackend;
}

export type EmbedWorkerMessage =
  | { type: 'download'; id: number; percent: number; message: string }
  | { type: 'loading'; id: number; backend: EmbeddingBackend; message: string }
  | { type: 'embedding'; id: number; backend: EmbeddingBackend; message: string }
  | { type: 'progress'; id: number; done: number; total: number }
  | {
      type: 'result';
      id: number;
      vectors: Float32Array[];
      dimensions: number;
      backend: EmbeddingBackend;
      model: string;
    }
  | { type: 'error'; id: number; message: string };
