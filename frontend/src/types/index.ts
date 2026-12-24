export type FileKind = 'pdf' | 'txt' | 'md';

export type DocumentStatus = 'ready' | 'error';

export type EmbeddingBackend = 'webgpu' | 'wasm';

export type EmbeddingStatus = 'ready' | 'error';

export interface Workspace {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  /** Set when the workspace name or description is changed. */
  updatedAt?: string;
}

export interface DocumentFile {
  id: string;
  name: string;
  kind: FileKind;
  size: number;
  workspaceId: string;
  addedAt: string;
  /** Present on processed documents. Older records may not have it. */
  status?: DocumentStatus;
  error?: string;
  pageCount?: number;
  chunkCount?: number;
  charCount?: number;
  /** Embedding state for processed documents. Older records may not have it. */
  embeddingStatus?: EmbeddingStatus;
  embeddingError?: string;
  embeddingModel?: string;
  embeddingDimensions?: number;
  embeddedChunkCount?: number;
  embeddingBackend?: EmbeddingBackend;
}

/** One piece of extracted text. Position and page are kept for later search. */
export interface TextChunk {
  id: string;
  documentId: string;
  documentName: string;
  /** Page number, starting at 1. TXT and Markdown files have page 1. */
  page: number;
  /** Chunk position in the document, starting at 0. */
  index: number;
  /** Character offsets in the page text. */
  start: number;
  end: number;
  text: string;
}

/** Extracted text of one document, stored locally in IndexedDB. */
export interface DocumentText {
  documentId: string;
  documentName: string;
  text: string;
  pages: string[];
  extractedAt: string;
}

/** Vector for one chunk, stored locally in IndexedDB. */
export interface ChunkEmbedding {
  chunkId: string;
  documentId: string;
  chunkIndex: number;
  model: string;
  dimensions: number;
  vector: Float32Array;
  createdAt: string;
}

export interface Settings {
  defaultWorkspaceId: string | null;
}

export type SearchSortOption = 'relevance' | 'newest' | 'oldest';

export type SearchDateFilterOption = 'all' | '7d' | '30d' | '90d' | 'year' | 'custom';

export type SearchFileTypeFilter = 'all' | FileKind;

/** Document filters used on the Search page. */
export interface SearchFilterValues {
  fileType: SearchFileTypeFilter;
  dateFilter: SearchDateFilterOption;
  /** ISO date (YYYY-MM-DD) used when dateFilter is 'custom'. */
  dateFrom: string;
  /** ISO date (YYYY-MM-DD) used when dateFilter is 'custom'. */
  dateTo: string;
}

/** One saved search in the local search history. */
export interface SearchHistoryEntry extends SearchFilterValues {
  id: string;
  query: string;
  /** Workspace id, or 'all'. */
  workspaceId: string;
  /** Document id, or 'all'. */
  documentId: string;
  /** Document ids for a multi-document search. Missing or empty means all documents. */
  documentIds?: string[];
  sort: SearchSortOption;
  searchedAt: string;
  resultCount: number;
}
