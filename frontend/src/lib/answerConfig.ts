/** Local answer model that runs in the browser worker. */
export const ANSWER_MODEL_ID = 'onnx-community/Qwen2.5-0.5B-Instruct';
/** Short model name shown in the interface. */
export const ANSWER_MODEL_NAME = 'Qwen2.5-0.5B-Instruct';
/** Maximum number of new tokens in a generated answer. */
export const ANSWER_MAX_NEW_TOKENS = 220;
/** Maximum characters of one chunk sent to the local model. */
export const ANSWER_MAX_SOURCE_CHARS = 1100;

export type AnswerBackend = 'webgpu' | 'wasm';

export interface AnswerChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenerateAnswerRequest {
  type: 'generate';
  id: number;
  messages: AnswerChatMessage[];
  maxNewTokens: number;
  /** Use a fixed backend instead of automatic selection. */
  forceBackend?: AnswerBackend;
}

export type AnswerWorkerMessage =
  | { type: 'download'; id: number; percent: number; message: string }
  | { type: 'loading'; id: number; message: string }
  | { type: 'generating'; id: number; message: string }
  | { type: 'result'; id: number; text: string; backend: AnswerBackend }
  | { type: 'error'; id: number; message: string };
