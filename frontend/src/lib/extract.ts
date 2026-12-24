import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { FileKind } from '@/types';
import {
  ChunkingCancelledError,
  chunkPagesAsync,
  type ChunkDraft,
} from '@/lib/chunk';
import { MAX_FILE_SIZE } from '@/lib/files';
import { yieldToMain } from '@/lib/scheduling';

export interface ProcessingProgress {
  stage: 'reading' | 'loading' | 'pages' | 'chunking';
  page?: number;
  pageCount?: number;
  /** Number of chunks created so far while the stage is 'chunking'. */
  chunksCreated?: number;
}

export interface ExtractedDocument {
  pages: string[];
  text: string;
  chunks: ChunkDraft[];
  charCount: number;
  pageCount: number;
}

/** An error with a message that is safe to show to the user. */
export class DocumentProcessingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocumentProcessingError';
  }
}

/** The user cancelled document processing. */
export class ProcessingCancelledError extends Error {
  constructor() {
    super('Processing was cancelled.');
    this.name = 'ProcessingCancelledError';
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ProcessingCancelledError();
}

const MAX_CONTROL_RATIO = 0.05;
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const LINE_SPACES = /[ \t\f\v\u00A0]+/g;
const NORMALIZE_LINE_BATCH = 2000;

/** Clean whitespace and control characters without changing the words. */
export function normalizeText(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_CHARS, ' ')
    .split('\n')
    .map((line) => line.replace(LINE_SPACES, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Same result as normalizeText, with yields so large text files stay responsive. */
async function normalizeTextAsync(input: string, signal?: AbortSignal): Promise<string> {
  throwIfAborted(signal);
  const flattened = input.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, ' ');
  const lines = flattened.split('\n');
  const cleaned = new Array<string>(lines.length);
  for (let start = 0; start < lines.length; start += NORMALIZE_LINE_BATCH) {
    throwIfAborted(signal);
    const end = Math.min(lines.length, start + NORMALIZE_LINE_BATCH);
    for (let index = start; index < end; index += 1) {
      cleaned[index] = lines[index].replace(LINE_SPACES, ' ').trim();
    }
    await yieldToMain();
  }
  throwIfAborted(signal);
  return cleaned.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function pageItemsToText(items: unknown[]): string {
  let text = '';
  for (const raw of items) {
    const item = raw as { str?: unknown; hasEOL?: unknown };
    if (typeof item.str !== 'string' || item.str.length === 0) continue;
    text += item.str;
    text += item.hasEOL === true ? '\n' : ' ';
  }
  return text;
}

function describePdfError(error: unknown): string {
  const name =
    error && typeof error === 'object' && 'name' in error
      ? String((error as { name: unknown }).name)
      : '';
  if (name === 'PasswordException') {
    return 'This PDF is password protected. Remove the password and try again.';
  }
  if (name === 'InvalidPDFException') {
    return 'This file is not a valid PDF. It may be damaged.';
  }
  if (name === 'MissingPDFException') {
    return 'This PDF is empty or damaged.';
  }
  if (error instanceof RangeError) {
    return 'This PDF is too large or damaged to read.';
  }
  return 'This PDF could not be read. It may be damaged.';
}

const PDF_HEADER = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

function hasPdfHeader(data: Uint8Array): boolean {
  const lastStart = Math.min(data.length - PDF_HEADER.length, 1023);
  for (let start = 0; start <= lastStart; start += 1) {
    let matches = true;
    for (let offset = 0; offset < PDF_HEADER.length; offset += 1) {
      if (data[start + offset] !== PDF_HEADER[offset]) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }
  return false;
}

async function extractPdf(
  file: File,
  onProgress?: (progress: ProcessingProgress) => void,
  signal?: AbortSignal,
): Promise<string[]> {
  throwIfAborted(signal);
  onProgress?.({ stage: 'loading' });

  let pdfjs: typeof import('pdfjs-dist');
  try {
    pdfjs = await import('pdfjs-dist');
  } catch {
    throw new DocumentProcessingError('The PDF reader could not be loaded.');
  }
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

  const data = new Uint8Array(await file.arrayBuffer());
  throwIfAborted(signal);
  if (data.length === 0) {
    throw new DocumentProcessingError('This PDF is empty or damaged.');
  }
  // Check the file signature before the PDF reader sees the file. The header
  // must be in the first 1024 bytes.
  if (!hasPdfHeader(data)) {
    throw new DocumentProcessingError('This file is not a valid PDF. It may be damaged.');
  }

  let pdf: Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>;
  try {
    pdf = await pdfjs.getDocument({
      data,
      // Text extraction never needs script evaluation, embedded fonts or XFA.
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: false,
      useWorkerFetch: false,
      enableXfa: false,
      withCredentials: false,
    }).promise;
  } catch (error) {
    throw new DocumentProcessingError(describePdfError(error));
  }

  try {
    const pages: string[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      throwIfAborted(signal);
      onProgress?.({ stage: 'pages', page: pageNumber, pageCount: pdf.numPages });
      let text: string;
      try {
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        text = normalizeText(pageItemsToText(content.items));
        page.cleanup();
      } catch {
        throw new DocumentProcessingError(`Page ${pageNumber} of this PDF could not be read.`);
      }
      pages.push(text);
      if (pageNumber % 4 === 0) await yieldToMain();
    }
    return pages;
  } finally {
    await pdf.destroy();
  }
}

async function extractPlainText(
  file: File,
  onProgress?: (progress: ProcessingProgress) => void,
  signal?: AbortSignal,
): Promise<string[]> {
  throwIfAborted(signal);
  onProgress?.({ stage: 'reading' });

  let raw: string;
  try {
    raw = await file.text();
  } catch {
    throw new DocumentProcessingError('This file could not be read.');
  }
  throwIfAborted(signal);

  if (raw.includes('\u0000')) {
    throw new DocumentProcessingError('This file does not contain readable text.');
  }
  if (raw.trim().length === 0) {
    throw new DocumentProcessingError('This file is empty.');
  }

  // Binary files often decode to many replacement characters.
  const replacementCount = (raw.match(/\uFFFD/g) ?? []).length;
  const nonSpaceCount = raw.replace(/\s/g, '').length;
  if (replacementCount > 5 && replacementCount / Math.max(nonSpaceCount, 1) > MAX_CONTROL_RATIO) {
    throw new DocumentProcessingError('This file does not contain readable text.');
  }

  const text = await normalizeTextAsync(raw, signal);
  if (text.length === 0) {
    throw new DocumentProcessingError('This file is empty.');
  }
  return [text];
}

/**
 * Extract text from a PDF, TXT or Markdown file and split it into chunks.
 * All work happens in the browser. The file is never sent anywhere.
 */
export async function extractDocument(
  file: File,
  kind: FileKind,
  onProgress?: (progress: ProcessingProgress) => void,
  signal?: AbortSignal,
): Promise<ExtractedDocument> {
  throwIfAborted(signal);
  if (file.size > MAX_FILE_SIZE) {
    throw new DocumentProcessingError('File is larger than 25 MB.');
  }
  let pages: string[];
  if (kind === 'pdf') {
    pages = await extractPdf(file, onProgress, signal);
  } else {
    pages = await extractPlainText(file, onProgress, signal);
  }
  throwIfAborted(signal);

  if (pages.every((page) => page.length === 0)) {
    throw new DocumentProcessingError(
      kind === 'pdf'
        ? 'No text was found in this PDF. Scanned images are not supported.'
        : 'This file is empty.',
    );
  }

  onProgress?.({ stage: 'chunking', chunksCreated: 0 });
  throwIfAborted(signal);
  let chunks: ChunkDraft[];
  try {
    chunks = await chunkPagesAsync(pages, {}, {
      signal,
      onChunks: (count) => onProgress?.({ stage: 'chunking', chunksCreated: count }),
    });
  } catch (error) {
    if (error instanceof ChunkingCancelledError) throw new ProcessingCancelledError();
    throw error;
  }
  throwIfAborted(signal);
  if (chunks.length === 0) {
    throw new DocumentProcessingError('No text was found in this file.');
  }

  const text = pages.filter((page) => page.length > 0).join('\n\n');
  return {
    pages,
    text,
    chunks,
    charCount: text.length,
    pageCount: pages.length,
  };
}
