import type { ChunkEmbedding, DocumentFile, TextChunk } from '@/types';
import { EMBEDDING_DIMENSIONS } from '@/lib/embeddingConfig';
import {
  EmbeddingError,
  embeddingClient,
  type EmbeddingProgress,
} from '@/lib/embeddings';
import { getSearchContent } from '@/lib/db';
import { notifyModelCacheChanged } from '@/lib/modelStatus';
import { Bm25Index, type Bm25Hit } from '@/lib/bm25';

/** Number of best matches shown by default. */
export const DEFAULT_SEARCH_LIMIT = 8;

/**
 * Chunks with a lower cosine similarity than this are not shown by meaning.
 * MiniLM gives unrelated text scores below this value in local tests.
 */
export const MIN_SIMILARITY = 0.3;

/** Constant of the Reciprocal Rank Fusion formula. */
export const RRF_K = 60;

/**
 * Keyword hits with a BM25 score below this fraction of the best keyword score
 * are weak matches (often common words in a long question) and are not fused.
 */
export const KEYWORD_MIN_RATIO = 0.5;

/** Weight of the meaning list in the RRF score. */
export const RRF_SEMANTIC_WEIGHT = 1;

/**
 * Weight of the keyword list in the RRF score.
 * The benchmark showed that a weight of 1.5 puts the right chunk first more
 * often than equal weights: keyword ranks are compact, while the meaning list
 * often holds several close chunks from the same document.
 */
export const RRF_KEYWORD_WEIGHT = 1.5;

/** An error with a message that is safe to show to the user. */
export class SearchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SearchError';
  }
}

/** How a result matched the query. */
export type MatchMode = 'keyword' | 'semantic' | 'both';

export interface SearchMatch {
  chunk: TextChunk;
  document: DocumentFile;
  /**
   * Score used for ranking. For hybrid search this is the RRF combined score.
   * For semantic-only search this is the cosine similarity.
   */
  score: number;
  mode: MatchMode;
  /** Cosine similarity, or null when the chunk was not matched by meaning. */
  semanticScore: number | null;
  /** BM25 score, or null when the chunk was not matched by keywords. */
  keywordScore: number | null;
  /** Position in the meaning-ranked list (1 = best), or null. */
  semanticRank: number | null;
  /** Position in the keyword-ranked list (1 = best), or null. */
  keywordRank: number | null;
  /** RRF combined score for hybrid search. Null for semantic-only search. */
  rrfScore: number | null;
}

export interface SearchOutcome {
  query: string;
  /** Workspace id, or 'all' when all workspaces were searched. */
  scope: string;
  /** Document id, or null when all documents in the scope were searched. */
  documentId: string | null;
  /** Selected document ids for a multi-document search. Empty when not used. */
  documentIds: string[];
  matches: SearchMatch[];
  scopeDocumentCount: number;
  /** Documents in the scope that have at least one saved embedding. */
  embeddedDocumentCount: number;
  /** Chunks checked by keyword search. */
  searchedChunkCount: number;
  /** Chunks compared by meaning. */
  embeddedChunkCount: number;
  /** Documents in the scope that have no embeddings yet. */
  skippedDocumentCount: number;
}

export interface SearchOptions {
  workspaceId?: string | null;
  documentId?: string | null;
  /** Search only these document ids together. Empty or null searches all documents in scope. */
  documentIds?: string[] | null;
  limit?: number;
  minScore?: number;
  signal?: AbortSignal;
  onProgress?: (progress: EmbeddingProgress) => void;
  /** Use this content instead of reading saved chunks and embeddings. */
  content?: SearchContent;
  /** RRF constant. Default is RRF_K. */
  rrfK?: number;
  /** Weight of the meaning list in the RRF score. Default is RRF_SEMANTIC_WEIGHT. */
  semanticWeight?: number;
  /** Weight of the keyword list in the RRF score. Default is RRF_KEYWORD_WEIGHT. */
  keywordWeight?: number;
}

/** Chunks and embeddings used for a search. */
export interface SearchContent {
  chunks: TextChunk[];
  embeddings: ChunkEmbedding[];
}

/** Short text that tells the user how a result matched the query. */
export function matchModeLabel(mode: MatchMode): string {
  switch (mode) {
    case 'both':
      return 'Matched by keywords and meaning';
    case 'keyword':
      return 'Matched by keywords';
    case 'semantic':
      return 'Matched by meaning';
  }
}

/** Score text shown under a result. */
export function formatMatchScores(match: SearchMatch): string {
  if (match.rrfScore === null) {
    if (match.semanticScore === null && match.keywordScore !== null) {
      return `Keywords ${match.keywordScore.toFixed(2)}`;
    }
    return `Similarity ${(match.semanticScore ?? 0).toFixed(3)}`;
  }
  const parts = [`Combined ${match.rrfScore.toFixed(4)}`];
  if (match.semanticScore !== null) parts.push(`Meaning ${match.semanticScore.toFixed(3)}`);
  if (match.keywordScore !== null) parts.push(`Keywords ${match.keywordScore.toFixed(2)}`);
  return parts.join(' · ');
}

/** Cosine similarity of two vectors. Returns 0 for empty, zero or unequal vectors. */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  const score = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Number.isFinite(score) ? score : 0;
}

interface Candidate {
  chunk: TextChunk;
  document: DocumentFile;
  embedding?: ChunkEmbedding;
}

interface LoadedCandidates {
  /** Every saved chunk in the search scope, used by keyword search. */
  all: Candidate[];
  /** Chunks with a valid saved embedding, used by meaning search. */
  embedded: Candidate[];
  embeddedDocumentIds: Set<string>;
  scopeDocuments: DocumentFile[];
}

function normalizeDocumentIds(value: SearchOptions['documentIds']): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim() && !ids.includes(item)) ids.push(item);
  }
  return ids;
}

function scopeDocumentsFor(
  documents: DocumentFile[],
  workspaceId: string | null,
  documentId: string | null,
  documentIds: string[],
): DocumentFile[] {
  const selected = new Set(documentIds);
  return documents.filter((doc) => {
    if (workspaceId && doc.workspaceId !== workspaceId) return false;
    if (documentId && doc.id !== documentId) return false;
    if (selected.size > 0 && !selected.has(doc.id)) return false;
    return true;
  });
}

async function loadCandidates(
  scopeDocuments: DocumentFile[],
  content?: SearchContent,
): Promise<LoadedCandidates> {
  const documentById = new Map(scopeDocuments.map((doc) => [doc.id, doc]));
  const { chunks, embeddings } = content ?? (await getSearchContent());
  const chunkById = new Map(chunks.map((chunk) => [chunk.id, chunk]));

  const embeddingByChunk = new Map<string, ChunkEmbedding>();
  for (const embedding of embeddings) {
    if (!documentById.has(embedding.documentId)) continue;
    if (
      embedding.dimensions !== EMBEDDING_DIMENSIONS ||
      !(embedding.vector instanceof Float32Array) ||
      embedding.vector.length !== EMBEDDING_DIMENSIONS
    ) {
      continue;
    }
    embeddingByChunk.set(embedding.chunkId, embedding);
  }

  const all: Candidate[] = [];
  const embedded: Candidate[] = [];
  const embeddedDocumentIds = new Set<string>();

  for (const chunk of chunks) {
    const document = documentById.get(chunk.documentId);
    if (!document || !chunkById.has(chunk.id)) continue;
    all.push({ chunk, document });
    const embedding = embeddingByChunk.get(chunk.id);
    if (embedding) {
      embedded.push({ chunk, document, embedding });
      embeddedDocumentIds.add(document.id);
    }
  }

  all.sort(
    (a, b) =>
      a.chunk.documentId.localeCompare(b.chunk.documentId) || a.chunk.index - b.chunk.index,
  );

  return { all, embedded, embeddedDocumentIds, scopeDocuments };
}

function assertQuery(query: string): string {
  const text = query.trim();
  if (!text) {
    throw new SearchError('Type a question or some words to search.');
  }
  return text;
}

async function embedQuery(
  text: string,
  options: SearchOptions,
): Promise<Float32Array> {
  let queryEmbedding;
  try {
    queryEmbedding = await embeddingClient.embed([text], {
      signal: options.signal,
      onProgress: options.onProgress,
    });
  } catch (error) {
    if (error instanceof EmbeddingError) {
      throw new SearchError(error.message);
    }
    throw error;
  }
  const queryVector = queryEmbedding.vectors[0];
  if (!queryVector || queryVector.length !== EMBEDDING_DIMENSIONS) {
    throw new SearchError('The query embedding has an unexpected size. Try again.');
  }
  notifyModelCacheChanged();
  return queryVector;
}

function compareChunks(a: { chunk: TextChunk }, b: { chunk: TextChunk }): number {
  return (
    a.chunk.documentId.localeCompare(b.chunk.documentId) || a.chunk.index - b.chunk.index
  );
}

/** Rank chunks by BM25 and leave out weak hits. */
function rankByKeywords(text: string, all: Candidate[]): Bm25Hit[] {
  const index = new Bm25Index(all.map(({ chunk }) => ({ id: chunk.id, text: chunk.text })));
  const hits = index.search(text);
  const bestKeywordScore = hits[0]?.score ?? 0;
  return hits.filter((hit) => hit.score >= bestKeywordScore * KEYWORD_MIN_RATIO);
}

/**
 * Keyword search only: rank chunks by BM25 over every saved chunk in scope.
 * Nothing is sent over the network.
 */
export async function keywordSearch(
  query: string,
  documents: DocumentFile[],
  options: SearchOptions = {},
): Promise<SearchOutcome> {
  const text = assertQuery(query);
  const workspaceId = options.workspaceId ?? null;
  const documentId = options.documentId ?? null;
  const documentIds = normalizeDocumentIds(options.documentIds);
  const scopeDocs = scopeDocumentsFor(documents, workspaceId, documentId, documentIds);

  const outcome: SearchOutcome = {
    query: text,
    scope: workspaceId ?? 'all',
    documentId,
    documentIds,
    matches: [],
    scopeDocumentCount: scopeDocs.length,
    embeddedDocumentCount: 0,
    searchedChunkCount: 0,
    embeddedChunkCount: 0,
    skippedDocumentCount: 0,
  };

  if (scopeDocs.length === 0) return outcome;

  const { all, embedded, embeddedDocumentIds } = await loadCandidates(scopeDocs, options.content);
  outcome.embeddedDocumentCount = embeddedDocumentIds.size;
  outcome.skippedDocumentCount = scopeDocs.filter(
    (doc) => !embeddedDocumentIds.has(doc.id),
  ).length;
  outcome.searchedChunkCount = all.length;
  outcome.embeddedChunkCount = embedded.length;

  if (all.length === 0) return outcome;

  const limit = Math.max(1, Math.trunc(options.limit ?? DEFAULT_SEARCH_LIMIT));
  const byId = new Map(all.map((candidate) => [candidate.chunk.id, candidate]));
  outcome.matches = rankByKeywords(text, all)
    .slice(0, limit)
    .flatMap((hit) => {
      const candidate = byId.get(hit.id);
      if (!candidate) return [];
      return [
        {
          chunk: candidate.chunk,
          document: candidate.document,
          score: hit.score,
          mode: 'keyword' as const,
          semanticScore: null,
          keywordScore: hit.score,
          semanticRank: null,
          keywordRank: hit.rank,
          rrfScore: null,
        },
      ];
    });

  return outcome;
}

/**
 * Semantic search only: rank saved chunks by cosine similarity to the query.
 * The query is turned into an embedding with the local model in the worker.
 * Nothing is sent over the network.
 */
export async function semanticSearch(
  query: string,
  documents: DocumentFile[],
  options: SearchOptions = {},
): Promise<SearchOutcome> {
  const text = assertQuery(query);
  const workspaceId = options.workspaceId ?? null;
  const documentId = options.documentId ?? null;
  const documentIds = normalizeDocumentIds(options.documentIds);
  const scopeDocs = scopeDocumentsFor(documents, workspaceId, documentId, documentIds);

  const outcome: SearchOutcome = {
    query: text,
    scope: workspaceId ?? 'all',
    documentId,
    documentIds,
    matches: [],
    scopeDocumentCount: scopeDocs.length,
    embeddedDocumentCount: 0,
    searchedChunkCount: 0,
    embeddedChunkCount: 0,
    skippedDocumentCount: 0,
  };

  if (scopeDocs.length === 0) return outcome;

  const { embedded, embeddedDocumentIds } = await loadCandidates(scopeDocs, options.content);
  outcome.embeddedDocumentCount = embeddedDocumentIds.size;
  outcome.skippedDocumentCount = scopeDocs.filter(
    (doc) => !embeddedDocumentIds.has(doc.id),
  ).length;
  outcome.searchedChunkCount = embedded.length;
  outcome.embeddedChunkCount = embedded.length;

  if (embedded.length === 0) return outcome;

  const queryVector = await embedQuery(text, options);
  const minScore = options.minScore ?? MIN_SIMILARITY;
  const limit = Math.max(1, Math.trunc(options.limit ?? DEFAULT_SEARCH_LIMIT));

  outcome.matches = embedded
    .map(({ chunk, document, embedding }) => ({
      chunk,
      document,
      similarity: cosineSimilarity(queryVector, embedding!.vector),
    }))
    .filter((item) => item.similarity >= minScore)
    .sort((a, b) => b.similarity - a.similarity || compareChunks(a, b))
    .slice(0, limit)
    .map((item) => ({
      chunk: item.chunk,
      document: item.document,
      score: item.similarity,
      mode: 'semantic' as const,
      semanticScore: item.similarity,
      keywordScore: null,
      semanticRank: null,
      keywordRank: null,
      rrfScore: null,
    }));

  return outcome;
}

/**
 * Hybrid search: BM25 keyword search and semantic search are run separately,
 * then merged with Reciprocal Rank Fusion (RRF).
 *
 * RRF score = 1 / (RRF_K + semantic rank) + 1 / (RRF_K + keyword rank).
 * A chunk that appears in both lists gets the sum of both parts.
 */
export async function hybridSearch(
  query: string,
  documents: DocumentFile[],
  options: SearchOptions = {},
): Promise<SearchOutcome> {
  const text = assertQuery(query);
  const workspaceId = options.workspaceId ?? null;
  const documentId = options.documentId ?? null;
  const documentIds = normalizeDocumentIds(options.documentIds);
  const scopeDocs = scopeDocumentsFor(documents, workspaceId, documentId, documentIds);

  const outcome: SearchOutcome = {
    query: text,
    scope: workspaceId ?? 'all',
    documentId,
    documentIds,
    matches: [],
    scopeDocumentCount: scopeDocs.length,
    embeddedDocumentCount: 0,
    searchedChunkCount: 0,
    embeddedChunkCount: 0,
    skippedDocumentCount: 0,
  };

  if (scopeDocs.length === 0) return outcome;

  const { all, embedded, embeddedDocumentIds } = await loadCandidates(scopeDocs, options.content);
  outcome.embeddedDocumentCount = embeddedDocumentIds.size;
  outcome.skippedDocumentCount = scopeDocs.filter(
    (doc) => !embeddedDocumentIds.has(doc.id),
  ).length;
  outcome.searchedChunkCount = all.length;
  outcome.embeddedChunkCount = embedded.length;

  if (all.length === 0 && embedded.length === 0) return outcome;

  // Keyword list: BM25 over every saved chunk in scope.
  const keywordById = new Map<string, Bm25Hit>(
    rankByKeywords(text, all).map((hit) => [hit.id, hit]),
  );

  // Meaning list: cosine similarity over chunks with saved embeddings.
  const semanticById = new Map<string, { score: number; rank: number }>();
  if (embedded.length > 0) {
    const queryVector = await embedQuery(text, options);
    const minScore = options.minScore ?? MIN_SIMILARITY;
    const ranked = embedded
      .map(({ chunk, embedding }) => ({
        chunk,
        score: cosineSimilarity(queryVector, embedding!.vector),
      }))
      .filter((item) => item.score >= minScore)
      .sort((a, b) => b.score - a.score || compareChunks(a, b));
    ranked.forEach((item, index) => {
      semanticById.set(item.chunk.id, { score: item.score, rank: index + 1 });
    });
  }

  // Merge both lists with RRF.
  const limit = Math.max(1, Math.trunc(options.limit ?? DEFAULT_SEARCH_LIMIT));
  const rrfK = options.rrfK ?? RRF_K;
  const semanticWeight = options.semanticWeight ?? RRF_SEMANTIC_WEIGHT;
  const keywordWeight = options.keywordWeight ?? RRF_KEYWORD_WEIGHT;
  const matches: SearchMatch[] = [];
  for (const { chunk, document } of all) {
    const keyword = keywordById.get(chunk.id);
    const semantic = semanticById.get(chunk.id);
    if (!keyword && !semantic) continue;

    let rrfScore = 0;
    if (semantic) rrfScore += semanticWeight / (rrfK + semantic.rank);
    if (keyword) rrfScore += keywordWeight / (rrfK + keyword.rank);

    const mode: MatchMode =
      semantic && keyword ? 'both' : semantic ? 'semantic' : 'keyword';

    matches.push({
      chunk,
      document,
      score: rrfScore,
      mode,
      semanticScore: semantic ? semantic.score : null,
      keywordScore: keyword ? keyword.score : null,
      semanticRank: semantic ? semantic.rank : null,
      keywordRank: keyword ? keyword.rank : null,
      rrfScore,
    });
  }

  outcome.matches = matches
    .sort(
      (a, b) =>
        (b.rrfScore ?? 0) - (a.rrfScore ?? 0) ||
        (b.semanticScore ?? -Infinity) - (a.semanticScore ?? -Infinity) ||
        (b.keywordScore ?? -Infinity) - (a.keywordScore ?? -Infinity) ||
        a.chunk.documentId.localeCompare(b.chunk.documentId) ||
        a.chunk.index - b.chunk.index,
    )
    .slice(0, limit);

  return outcome;
}
