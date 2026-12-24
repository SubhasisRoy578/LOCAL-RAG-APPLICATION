import { yieldToMain } from '@/lib/scheduling';

export const CHUNK_SIZE = 1000;
export const CHUNK_OVERLAP = 150;

export interface ChunkDraft {
  /** Page number, starting at 1. */
  page: number;
  /** Chunk position in the document, starting at 0. */
  index: number;
  /** Character offsets in the page text. */
  start: number;
  end: number;
  text: string;
}

export interface ChunkOptions {
  size?: number;
  overlap?: number;
}

interface RawChunk {
  start: number;
  end: number;
  text: string;
}

/** The user cancelled chunking. */
export class ChunkingCancelledError extends Error {
  constructor() {
    super('Chunking was cancelled.');
    this.name = 'ChunkingCancelledError';
  }
}

function isSpace(char: string): boolean {
  return char === ' ' || char === '\n' || char === '\t';
}

/**
 * Split one page of text into overlapping chunks, one at a time.
 * Chunks try to end at a space or a new line so words stay whole.
 * Offsets point into the given text.
 */
export function* chunkTextIter(
  text: string,
  { size = CHUNK_SIZE, overlap = CHUNK_OVERLAP }: ChunkOptions = {},
): Generator<RawChunk> {
  if (size <= 0) throw new Error('Chunk size must be positive.');
  if (overlap < 0 || overlap >= size) throw new Error('Chunk overlap must be smaller than the size.');

  const length = text.length;
  if (length === 0) return;

  let start = 0;
  while (start < length) {
    let end = Math.min(start + size, length);

    if (end < length) {
      // Do not cut a word when a space or new line is close to the limit.
      const earliest = start + Math.max(1, Math.floor(size * 0.5));
      for (let i = end; i >= earliest; i -= 1) {
        if (isSpace(text[i])) {
          end = i;
          break;
        }
      }
    }

    let trimmedStart = start;
    let trimmedEnd = end;
    while (trimmedStart < trimmedEnd && isSpace(text[trimmedStart])) trimmedStart += 1;
    while (trimmedEnd > trimmedStart && isSpace(text[trimmedEnd - 1])) trimmedEnd -= 1;

    if (trimmedEnd > trimmedStart) {
      yield {
        start: trimmedStart,
        end: trimmedEnd,
        text: text.slice(trimmedStart, trimmedEnd),
      };
    }

    if (end >= length) break;

    // Step forward and keep some text from the end for context.
    let next = end - overlap;
    if (next <= start) next = end;
    // Start the overlap at a word boundary so a word is not split in two.
    if (next > start && next < end && !isSpace(text[next - 1]) && !isSpace(text[next])) {
      for (let i = next; i < end; i += 1) {
        if (isSpace(text[i])) {
          next = i + 1;
          break;
        }
      }
    }
    start = next;
  }
}

/** Split one page of text into overlapping chunks. */
export function chunkText(
  text: string,
  options: ChunkOptions = {},
): RawChunk[] {
  return [...chunkTextIter(text, options)];
}

/** Split each page separately so a chunk never spans two pages. */
export function chunkPages(pages: string[], options: ChunkOptions = {}): ChunkDraft[] {
  const chunks: ChunkDraft[] = [];
  let index = 0;
  pages.forEach((pageText, pageIndex) => {
    for (const chunk of chunkTextIter(pageText, options)) {
      chunks.push({
        page: pageIndex + 1,
        index,
        start: chunk.start,
        end: chunk.end,
        text: chunk.text,
      });
      index += 1;
    }
  });
  return chunks;
}

export interface ChunkPagesAsyncHooks {
  signal?: AbortSignal;
  /** Number of chunks to create before the work yields to the browser. */
  yieldEvery?: number;
  /** Called with the number of chunks created so far. */
  onChunks?: (count: number) => void;
}

/**
 * Same result as chunkPages, but yields to the browser between batches of
 * chunks. Large documents stay responsive and can be cancelled.
 */
export async function chunkPagesAsync(
  pages: string[],
  options: ChunkOptions = {},
  hooks: ChunkPagesAsyncHooks = {},
): Promise<ChunkDraft[]> {
  const chunks: ChunkDraft[] = [];
  const yieldEvery = Math.max(1, Math.trunc(hooks.yieldEvery ?? 24));
  let index = 0;
  let sinceYield = 0;

  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    if (hooks.signal?.aborted) throw new ChunkingCancelledError();
    for (const chunk of chunkTextIter(pages[pageIndex], options)) {
      chunks.push({
        page: pageIndex + 1,
        index,
        start: chunk.start,
        end: chunk.end,
        text: chunk.text,
      });
      index += 1;
      sinceYield += 1;
      if (index % 32 === 0) hooks.onChunks?.(index);
      if (sinceYield >= yieldEvery) {
        sinceYield = 0;
        await yieldToMain();
        if (hooks.signal?.aborted) throw new ChunkingCancelledError();
      }
    }
    await yieldToMain();
    if (hooks.signal?.aborted) throw new ChunkingCancelledError();
  }
  hooks.onChunks?.(index);
  return chunks;
}
