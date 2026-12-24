import type { DocumentFile, DocumentText, TextChunk } from '@/types';
import { chunkPages } from '@/lib/chunk';

/** An error with a message that is safe to show to the user. */
export class DocumentActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocumentActionError';
  }
}

export interface ReprocessResult {
  text: DocumentText;
  chunks: TextChunk[];
  /** Document metadata after successful reprocessing. */
  patch: Partial<Omit<DocumentFile, 'id'>>;
}

/** Rebuild page texts from saved chunks when full text is missing. */
export function pagesFromChunks(chunks: TextChunk[]): string[] {
  if (chunks.length === 0) return [];
  const pageCount = Math.max(...chunks.map((chunk) => chunk.page));
  const pages: string[] = [];
  for (let page = 1; page <= pageCount; page += 1) {
    pages.push(
      chunks
        .filter((chunk) => chunk.page === page)
        .sort((a, b) => a.index - b.index)
        .map((chunk) => chunk.text)
        .join('\n\n'),
    );
  }
  return pages;
}

/** Use saved pages, or rebuild them from saved chunks when pages are not stored. */
export function getSavedPages(
  text: DocumentText | undefined,
  chunks: TextChunk[],
): string[] {
  if (text && text.pages.length > 0) return text.pages;
  return pagesFromChunks(chunks);
}

/**
 * Re-chunk saved pages with the current chunk settings. Old embeddings are
 * not valid for new chunk ids, so the patch marks embeddings as not created.
 */
export function buildReprocessedContent(
  document: Pick<DocumentFile, 'id' | 'name'>,
  pages: string[],
  now: Date = new Date(),
): ReprocessResult {
  const cleanPages = pages.map((page) => (typeof page === 'string' ? page : ''));
  if (cleanPages.every((page) => page.trim().length === 0)) {
    throw new DocumentActionError(
      'The saved text for this document is empty. Add the file again to process it.',
    );
  }
  const drafts = chunkPages(cleanPages);
  if (drafts.length === 0) {
    throw new DocumentActionError('No text chunks could be created from the saved text.');
  }
  const chunks: TextChunk[] = drafts.map((draft) => ({
    id: `${document.id}:${draft.index}`,
    documentId: document.id,
    documentName: document.name,
    page: draft.page,
    index: draft.index,
    start: draft.start,
    end: draft.end,
    text: draft.text,
  }));
  const body = cleanPages.filter((page) => page.length > 0).join('\n\n');
  const text: DocumentText = {
    documentId: document.id,
    documentName: document.name,
    text: body,
    pages: cleanPages,
    extractedAt: now.toISOString(),
  };
  return {
    text,
    chunks,
    patch: {
      pageCount: cleanPages.length,
      chunkCount: chunks.length,
      charCount: body.length,
      status: 'ready',
      error: undefined,
      embeddingStatus: undefined,
      embeddingError: undefined,
      embeddingModel: undefined,
      embeddingDimensions: undefined,
      embeddedChunkCount: 0,
      embeddingBackend: undefined,
    },
  };
}
