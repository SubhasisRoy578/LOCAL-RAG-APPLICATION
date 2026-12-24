import type { DocumentFile, FileKind } from '@/types';
import { getEmbeddingStatus, getProcessingStatus } from '@/lib/documentStatus';

export type DocumentSortOption = 'newest' | 'oldest' | 'name' | 'size';

export type DocumentStatusFilter =
  | 'all'
  | 'ready'
  | 'processing-error'
  | 'embedded'
  | 'not-embedded'
  | 'embedding-error';

export const DOCUMENT_SORT_LABEL: Record<DocumentSortOption, string> = {
  newest: 'Newest first',
  oldest: 'Oldest first',
  name: 'Name A–Z',
  size: 'Largest first',
};

export const DOCUMENT_SORT_OPTIONS: DocumentSortOption[] = ['newest', 'oldest', 'name', 'size'];

export const DOCUMENT_STATUS_FILTER_LABEL: Record<DocumentStatusFilter, string> = {
  all: 'All statuses',
  ready: 'Ready',
  'processing-error': 'Processing error',
  embedded: 'Embedded',
  'not-embedded': 'Needs embeddings',
  'embedding-error': 'Embedding error',
};

export const DOCUMENT_STATUS_FILTER_OPTIONS: DocumentStatusFilter[] = [
  'all',
  'ready',
  'processing-error',
  'embedded',
  'not-embedded',
  'embedding-error',
];

export function matchesDocumentStatusFilter(
  document: Pick<
    DocumentFile,
    | 'status'
    | 'error'
    | 'chunkCount'
    | 'embeddingStatus'
    | 'embeddingError'
    | 'embeddedChunkCount'
    | 'embeddingDimensions'
  >,
  filter: DocumentStatusFilter,
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'ready':
      return getProcessingStatus(document).state === 'ready';
    case 'processing-error':
      return getProcessingStatus(document).state === 'error';
    case 'embedded':
      return getEmbeddingStatus(document).state === 'ready';
    case 'not-embedded': {
      const state = getEmbeddingStatus(document).state;
      return state === 'missing' || state === 'partial';
    }
    case 'embedding-error':
      return getEmbeddingStatus(document).state === 'error';
  }
}

export interface DocumentFilterOptions {
  workspaceId?: string;
  kind?: 'all' | FileKind;
  status?: DocumentStatusFilter;
  query?: string;
}

export function filterDocuments(
  documents: DocumentFile[],
  options: DocumentFilterOptions = {},
): DocumentFile[] {
  const workspaceId = options.workspaceId ?? 'all';
  const kind = options.kind ?? 'all';
  const status = options.status ?? 'all';
  const query = (options.query ?? '').trim().toLowerCase();
  return documents.filter((document) => {
    if (workspaceId !== 'all' && document.workspaceId !== workspaceId) return false;
    if (kind !== 'all' && document.kind !== kind) return false;
    if (!matchesDocumentStatusFilter(document, status)) return false;
    if (query && !document.name.toLowerCase().includes(query)) return false;
    return true;
  });
}

export function sortDocuments(
  documents: DocumentFile[],
  sort: DocumentSortOption,
): DocumentFile[] {
  const entries = documents.map((document, index) => {
    const time = Date.parse(document.addedAt);
    return { document, index, time: Number.isFinite(time) ? time : null };
  });
  entries.sort((a, b) => {
    switch (sort) {
      case 'newest':
      case 'oldest': {
        if (a.time === null && b.time === null) return a.index - b.index;
        if (a.time === null) return 1;
        if (b.time === null) return -1;
        if (a.time !== b.time) return sort === 'newest' ? b.time - a.time : a.time - b.time;
        return a.index - b.index;
      }
      case 'name':
        return (
          a.document.name.localeCompare(b.document.name, undefined, { sensitivity: 'base' }) ||
          a.index - b.index
        );
      case 'size':
        return b.document.size - a.document.size || a.index - b.index;
    }
  });
  return entries.map((entry) => entry.document);
}
