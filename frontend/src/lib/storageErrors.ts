export type LocalStorageErrorKind = 'quota' | 'memory' | 'unavailable' | 'unknown';

export const STORAGE_QUOTA_MESSAGE =
  'This browser does not have enough storage space. Delete some documents or free space, then try again. Saved data was not removed.';

export const MEMORY_ERROR_MESSAGE =
  'This browser does not have enough memory for this action. Close other tabs and try again. Saved data was kept.';

/** An error from browser storage with a message that is safe to show to the user. */
export class LocalStorageError extends Error {
  readonly kind: LocalStorageErrorKind;

  constructor(kind: LocalStorageErrorKind, message: string) {
    super(message);
    this.name = 'LocalStorageError';
    this.kind = kind;
  }
}

function readName(error: unknown): string {
  if (error && typeof error === 'object' && 'name' in error) {
    return String((error as { name: unknown }).name);
  }
  return '';
}

function readMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return '';
}

function readCode(error: unknown): number | null {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code: unknown }).code;
    return typeof code === 'number' ? code : null;
  }
  return null;
}

/** True for a browser quota or full-storage error. */
export function isQuotaExceededError(error: unknown): boolean {
  const name = readName(error);
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') return true;
  if (readCode(error) === 22 && /quota/i.test(name)) return true;
  const message = readMessage(error);
  return /quota|storage.*full|storage.*exceeded|disk.*full|not enough (?:free )?space/i.test(message);
}

/** True for an out-of-memory or allocation error. */
export function isMemoryError(error: unknown): boolean {
  if (error instanceof RangeError) return true;
  const name = readName(error);
  if (name === 'RangeError') return true;
  const message = readMessage(error);
  return /out of memory|allocation failed|array buffer allocation|invalid string length|cannot allocate|bad_alloc|memory access out of bounds|\boom\b/i.test(
    message,
  );
}

/** True when the browser cannot use its local storage. */
export function isStorageUnavailableError(error: unknown): boolean {
  const name = readName(error);
  if (name === 'InvalidStateError' || name === 'SecurityError' || name === 'NotAllowedError') {
    return true;
  }
  const message = readMessage(error);
  return /not support local|storage is not available|blocked by another tab|could not be opened|transaction.*not active/i.test(
    message,
  );
}

/** Turn a storage failure into a clear error with a safe message. */
export function toLocalStorageError(
  error: unknown,
  fallback = 'Local data could not be saved in this browser. Try again.',
): LocalStorageError {
  if (error instanceof LocalStorageError) return error;
  if (isQuotaExceededError(error)) return new LocalStorageError('quota', STORAGE_QUOTA_MESSAGE);
  if (isMemoryError(error)) return new LocalStorageError('memory', MEMORY_ERROR_MESSAGE);
  if (isStorageUnavailableError(error)) {
    return new LocalStorageError(
      'unavailable',
      fallback,
    );
  }
  return new LocalStorageError('unknown', fallback);
}

/** User-safe text for any failure, with extra handling for quota and memory errors. */
export function describeStorageError(
  error: unknown,
  fallback = 'Local data could not be saved in this browser. Try again.',
): string {
  if (error instanceof LocalStorageError) return error.message;
  if (isQuotaExceededError(error)) return STORAGE_QUOTA_MESSAGE;
  if (isMemoryError(error)) return MEMORY_ERROR_MESSAGE;
  return fallback;
}
