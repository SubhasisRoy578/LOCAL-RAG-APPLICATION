import {
  AnswerCancelledError,
  type AnswerGenerationRequest,
  type AnswerGenerator,
  type AnswerProgress,
} from '@/lib/answer';
import {
  type AnswerWorkerMessage,
  type GenerateAnswerRequest,
} from '@/lib/answerConfig';
import { notifyModelCacheChanged } from '@/lib/modelStatus';

/** An error with a message that is safe to show to the user. */
export class LocalAnswerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocalAnswerError';
  }
}

export interface AnswerWorker {
  postMessage(message: GenerateAnswerRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<AnswerWorkerMessage>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}

type WorkerFactory = () => AnswerWorker;

export const ANSWER_WORKER_UNSUPPORTED_MESSAGE =
  'This browser does not support background workers. Quoted answers still work.';

/** Start a new local answer worker. Exported so tests can use a fake worker. */
export function createAnswerWorker(): AnswerWorker {
  if (typeof Worker === 'undefined') {
    throw new LocalAnswerError(ANSWER_WORKER_UNSUPPORTED_MESSAGE);
  }
  const worker = new Worker(new URL('../workers/answer.worker.ts', import.meta.url), {
    type: 'module',
    name: 'localrag-answers',
  });
  return worker as unknown as AnswerWorker;
}

function mapProgress(message: AnswerWorkerMessage): AnswerProgress | null {
  switch (message.type) {
    case 'download':
      return {
        stage: message.message,
        percent: 5 + Math.round(Math.max(0, Math.min(100, message.percent)) * 0.45),
      };
    case 'loading':
      return { stage: message.message, percent: 55 };
    case 'generating':
      return { stage: message.message, percent: 72 };
    default:
      return null;
  }
}

/**
 * Runs local answer generation in one Web Worker. The model stays loaded in
 * the worker between answers. Cancel stops the worker at once.
 */
export class LocalAnswerClient {
  private worker: AnswerWorker | null = null;
  private active: {
    id: number;
    reject: (error: Error) => void;
    cleanup: () => void;
  } | null = null;
  private nextId = 1;
  private readonly workerFactory: WorkerFactory;

  constructor(workerFactory: WorkerFactory = createAnswerWorker) {
    this.workerFactory = workerFactory;
  }

  get isBusy(): boolean {
    return this.active !== null;
  }

  generate(request: AnswerGenerationRequest): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      if (this.active) {
        reject(
          new LocalAnswerError(
            'The local model is already creating an answer. Wait for it to finish or cancel it.',
          ),
        );
        return;
      }
      if (request.signal?.aborted) {
        reject(new AnswerCancelledError());
        return;
      }

      let worker: AnswerWorker;
      try {
        worker = this.ensureWorker();
      } catch (error) {
        reject(
          new LocalAnswerError(
            error instanceof LocalAnswerError
              ? error.message
              : 'The local answer worker could not start in this browser.',
          ),
        );
        return;
      }

      const id = this.nextId;
      this.nextId += 1;
      const onAbort = () => {
        if (this.active?.id === id) this.cancel();
      };
      const cleanup = () => {
        request.signal?.removeEventListener('abort', onAbort);
      };
      const active = { id, reject, cleanup };
      this.active = active;
      request.signal?.addEventListener('abort', onAbort, { once: true });

      const fail = (message: string) => {
        if (this.active !== active) return;
        this.active = null;
        cleanup();
        reject(new LocalAnswerError(message));
      };

      worker.onmessage = (event) => {
        if (this.active !== active) return;
        const message = event.data;
        if (!message || message.id !== id) return;
        if (message.type === 'result') {
          this.active = null;
          cleanup();
          notifyModelCacheChanged();
          resolve(message.text);
          return;
        }
        if (message.type === 'error') {
          this.active = null;
          cleanup();
          reject(
            new LocalAnswerError(message.message || 'The local model could not create an answer.'),
          );
          return;
        }
        const progress = mapProgress(message);
        if (progress) request.onProgress?.(progress);
      };

      worker.onerror = () => {
        if (this.active !== active) return;
        this.active = null;
        cleanup();
        this.disposeWorker();
        reject(new LocalAnswerError('The local answer worker stopped because of an error.'));
      };
      worker.onmessageerror = () => {
        fail('The local answer worker sent data that could not be read.');
      };

      try {
        worker.postMessage({
          type: 'generate',
          id,
          messages: request.messages,
          maxNewTokens: request.maxNewTokens,
        });
      } catch {
        fail('The local answer worker could not start the job.');
      }
    });
  }

  /** Stop the current job and free the model. */
  cancel(): void {
    const active = this.active;
    if (!active) return;
    this.active = null;
    active.cleanup();
    this.disposeWorker();
    active.reject(new AnswerCancelledError());
  }

  /** Free the worker and its model. */
  dispose(): void {
    if (this.active) {
      this.cancel();
      return;
    }
    this.disposeWorker();
  }

  private ensureWorker(): AnswerWorker {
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
}

/** One shared client for the app. */
export const localAnswerClient = new LocalAnswerClient();

/** Answer generator used by the Search page. */
export const localAnswerGenerator: AnswerGenerator = (request) =>
  localAnswerClient.generate(request);
