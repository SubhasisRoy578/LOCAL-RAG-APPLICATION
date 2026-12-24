import type { ChunkEmbedding, DocumentFile, TextChunk } from '@/types';
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL_NAME } from '@/lib/embeddingConfig';
import {
  EmbeddingCancelledError,
  embeddingClient,
  type EmbeddingProgress,
} from '@/lib/embeddings';
import { extractDocument } from '@/lib/extract';
import {
  KEYWORD_MIN_RATIO,
  MIN_SIMILARITY,
  RRF_K,
  RRF_KEYWORD_WEIGHT,
  RRF_SEMANTIC_WEIGHT,
  hybridSearch,
  keywordSearch,
  semanticSearch,
  type MatchMode,
  type SearchContent,
  type SearchOptions,
} from '@/lib/search';
import {
  BENCHMARK_DOCUMENTS,
  BENCHMARK_NAME,
  BENCHMARK_QUERIES,
  type QueryCategory,
} from './dataset';

export type BenchmarkMethodId = 'bm25' | 'semantic' | 'hybrid';

/** Number of top results kept for each query. */
export const BENCHMARK_LIMIT = 10;

export interface BenchmarkRankedChunk {
  chunkId: string;
  documentId: string;
  documentName: string;
  chunkIndex: number;
  /** Position in the returned list, starting at 1. */
  rank: number;
  score: number;
  mode: MatchMode;
  semanticScore: number | null;
  keywordScore: number | null;
  /** Judged relevance grade: 0, 1 or 2. */
  grade: number;
}

export interface BenchmarkMethodResult {
  ranked: BenchmarkRankedChunk[];
  durationMs: number;
}

export interface BenchmarkQueryResult {
  id: string;
  query: string;
  category: QueryCategory;
  relevantGrades: number[];
  relevantChunks: { documentName: string; chunkIndex: number; grade: number }[];
  methods: Record<BenchmarkMethodId, BenchmarkMethodResult>;
}

export interface BenchmarkRun {
  startedAt: string;
  totalMs: number;
  embedMs: number;
  embedding: {
    model: string;
    backend: string;
    dimensions: number;
  };
  dataset: {
    name: string;
    documentCount: number;
    chunkCount: number;
    queryCount: number;
    categoryCounts: Record<QueryCategory, number>;
  };
  config: {
    limit: number;
    rrfK: number;
    semanticWeight: number;
    keywordWeight: number;
    keywordMinRatio: number;
    minSimilarity: number;
  };
  /** Problems found while checking the test collection. Empty is normal. */
  issues: string[];
  queries: BenchmarkQueryResult[];
}

export interface BenchmarkCollection {
  documents: DocumentFile[];
  content: SearchContent;
  embedMs: number;
  embedding: BenchmarkRun['embedding'];
}

export interface BenchmarkProgress {
  stage: string;
  percent: number;
}

function normalizeForMatch(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function mapEmbeddingProgress(progress: EmbeddingProgress): BenchmarkProgress {
  switch (progress.stage) {
    case 'download':
      return { stage: progress.message, percent: 10 + Math.round(progress.percent * 0.3) };
    case 'loading':
      return { stage: progress.message, percent: 20 };
    case 'embedding':
      return progress.done > 0
        ? {
            stage: `Creating test chunk embeddings: ${progress.done} of ${progress.total}`,
            percent: 25 + Math.round((progress.done / Math.max(progress.total, 1)) * 30),
          }
        : { stage: progress.message, percent: 22 };
    case 'retrying':
      return { stage: progress.message, percent: 15 };
  }
}

/**
 * Process the built-in test documents with the real extraction, chunking and
 * embedding code, fully in memory. Saved documents and IndexedDB are not used.
 */
export async function buildBenchmarkCollection(options: {
  signal?: AbortSignal;
  onProgress?: (progress: BenchmarkProgress) => void;
} = {}): Promise<BenchmarkCollection> {
  const { signal, onProgress } = options;
  const now = new Date().toISOString();
  const documents: DocumentFile[] = [];
  const chunks: TextChunk[] = [];

  for (let i = 0; i < BENCHMARK_DOCUMENTS.length; i += 1) {
    if (signal?.aborted) throw new EmbeddingCancelledError();
    const source = BENCHMARK_DOCUMENTS[i];
    onProgress?.({
      stage: `Reading test documents: ${source.name} (${i + 1} of ${BENCHMARK_DOCUMENTS.length})`,
      percent: 2 + Math.round((i / BENCHMARK_DOCUMENTS.length) * 8),
    });
    const file = new File([source.text], source.name, {
      type: source.kind === 'md' ? 'text/markdown' : 'text/plain',
    });
    const extracted = await extractDocument(file, source.kind, undefined, signal);
    documents.push({
      id: source.id,
      name: source.name,
      kind: source.kind,
      size: source.text.length,
      workspaceId: 'benchmark',
      addedAt: now,
      status: 'ready',
      pageCount: extracted.pageCount,
      chunkCount: extracted.chunks.length,
      charCount: extracted.charCount,
    });
    for (const chunk of extracted.chunks) {
      chunks.push({
        id: `${source.id}:${chunk.index}`,
        documentId: source.id,
        documentName: source.name,
        page: chunk.page,
        index: chunk.index,
        start: chunk.start,
        end: chunk.end,
        text: chunk.text,
      });
    }
  }

  if (signal?.aborted) throw new EmbeddingCancelledError();
  onProgress?.({ stage: 'Loading the embedding model', percent: 12 });
  const startedEmbed = performance.now();
  const result = await embeddingClient.embed(
    chunks.map((chunk) => chunk.text),
    {
      signal,
      onProgress: (progress) => onProgress?.(mapEmbeddingProgress(progress)),
    },
  );
  const embedMs = performance.now() - startedEmbed;

  if (result.dimensions !== EMBEDDING_DIMENSIONS) {
    throw new Error('The embedding model returned an unexpected vector size.');
  }

  const createdAt = new Date().toISOString();
  const embeddings: ChunkEmbedding[] = chunks.map((chunk, index) => ({
    chunkId: chunk.id,
    documentId: chunk.documentId,
    chunkIndex: chunk.index,
    model: result.model,
    dimensions: result.dimensions,
    vector: result.vectors[index],
    createdAt,
  }));

  return {
    documents,
    content: { chunks, embeddings },
    embedMs,
    embedding: {
      model: result.model || EMBEDDING_MODEL_NAME,
      backend: result.backend,
      dimensions: result.dimensions,
    },
  };
}

interface Judgement {
  judgements: Map<string, Map<string, number>>;
  relevantChunksByQuery: Map<string, { documentName: string; chunkIndex: number; grade: number }[]>;
  issues: string[];
}

/** Match each query's expected snippets to real chunks and build the grade map. */
export function judgeBenchmarkQueries(chunks: TextChunk[]): Judgement {
  const normalizedChunks = chunks.map((chunk) => ({
    chunk,
    text: normalizeForMatch(chunk.text),
  }));
  const judgements = new Map<string, Map<string, number>>();
  const relevantChunksByQuery = new Map<
    string,
    { documentName: string; chunkIndex: number; grade: number }[]
  >();
  const issues: string[] = [];

  for (const query of BENCHMARK_QUERIES) {
    const grades = new Map<string, number>();
    for (const relevant of query.relevant) {
      const needle = normalizeForMatch(relevant.snippet);
      const matches = normalizedChunks.filter(({ text }) => text.includes(needle));
      if (matches.length === 0) {
        issues.push(
          `Query ${query.id}: snippet not found in any chunk: "${relevant.snippet.slice(0, 60)}"`,
        );
        continue;
      }
      for (const { chunk } of matches) {
        grades.set(chunk.id, Math.max(grades.get(chunk.id) ?? 0, relevant.grade));
      }
    }
    judgements.set(query.id, grades);
    if (grades.size > 0) {
      const relevantChunks = [...grades.entries()].map(([chunkId, grade]) => {
        const chunk = chunks.find((item) => item.id === chunkId)!;
        return {
          documentName: chunk.documentName,
          chunkIndex: chunk.index,
          grade,
        };
      });
      relevantChunksByQuery.set(query.id, relevantChunks);
    } else {
      issues.push(`Query ${query.id} has no matching relevant chunk and was skipped.`);
    }
  }

  return { judgements, relevantChunksByQuery, issues };
}

function toRankedChunks(
  matches: Awaited<ReturnType<typeof keywordSearch>>['matches'],
  grades: Map<string, number>,
): BenchmarkRankedChunk[] {
  return matches.map((match, index) => ({
    chunkId: match.chunk.id,
    documentId: match.document.id,
    documentName: match.document.name,
    chunkIndex: match.chunk.index,
    rank: index + 1,
    score: match.score,
    mode: match.mode,
    semanticScore: match.semanticScore,
    keywordScore: match.keywordScore,
    grade: grades.get(match.chunk.id) ?? 0,
  }));
}

export interface RunBenchmarkOptions {
  signal?: AbortSignal;
  onProgress?: (progress: BenchmarkProgress) => void;
  /** Extra low-level options for experiments. The page uses the defaults. */
  searchOptions?: Partial<Pick<SearchOptions, 'rrfK' | 'semanticWeight' | 'keywordWeight'>>;
}

/**
 * Run all test queries with BM25, semantic and hybrid search and measure them.
 * Everything runs in this browser. Saved data is not read or changed.
 */
export async function runBenchmark(options: RunBenchmarkOptions = {}): Promise<BenchmarkRun> {
  const { signal, onProgress } = options;
  const startedAt = new Date().toISOString();
  const started = performance.now();

  const collection = await buildBenchmarkCollection({ signal, onProgress });
  const { judgements, relevantChunksByQuery, issues } = judgeBenchmarkQueries(
    collection.content.chunks,
  );

  const categoryCounts: Record<QueryCategory, number> = {
    keyword: 0,
    paraphrase: 0,
    mixed: 0,
  };
  for (const query of BENCHMARK_QUERIES) {
    categoryCounts[query.category] += 1;
  }

  const searchOptions: SearchOptions = {
    limit: BENCHMARK_LIMIT,
    content: collection.content,
    signal,
    ...options.searchOptions,
  };

  const queries: BenchmarkQueryResult[] = [];
  const scorable = BENCHMARK_QUERIES.filter((query) => relevantChunksByQuery.has(query.id));

  for (let i = 0; i < scorable.length; i += 1) {
    if (signal?.aborted) throw new EmbeddingCancelledError();
    const query = scorable[i];
    const grades = judgements.get(query.id) ?? new Map<string, number>();
    onProgress?.({
      stage: `Searching test query ${i + 1} of ${scorable.length}: ${query.query}`,
      percent: 62 + Math.round((i / Math.max(scorable.length, 1)) * 36),
    });

    const runMethod = async (
      method: BenchmarkMethodId,
    ): Promise<BenchmarkMethodResult> => {
      const startedQuery = performance.now();
      const outcome =
        method === 'bm25'
          ? await keywordSearch(query.query, collection.documents, searchOptions)
          : method === 'semantic'
            ? await semanticSearch(query.query, collection.documents, searchOptions)
            : await hybridSearch(query.query, collection.documents, searchOptions);
      return {
        ranked: toRankedChunks(outcome.matches, grades),
        durationMs: performance.now() - startedQuery,
      };
    };

    const bm25 = await runMethod('bm25');
    const semantic = await runMethod('semantic');
    const hybrid = await runMethod('hybrid');

    queries.push({
      id: query.id,
      query: query.query,
      category: query.category,
      relevantGrades: [...grades.values()].sort((a, b) => b - a),
      relevantChunks: relevantChunksByQuery.get(query.id) ?? [],
      methods: { bm25, semantic, hybrid },
    });
  }

  if (signal?.aborted) throw new EmbeddingCancelledError();
  onProgress?.({ stage: 'Benchmark complete', percent: 100 });

  return {
    startedAt,
    totalMs: performance.now() - started,
    embedMs: collection.embedMs,
    embedding: collection.embedding,
    dataset: {
      name: BENCHMARK_NAME,
      documentCount: collection.documents.length,
      chunkCount: collection.content.chunks.length,
      queryCount: queries.length,
      categoryCounts,
    },
    config: {
      limit: BENCHMARK_LIMIT,
      rrfK: options.searchOptions?.rrfK ?? RRF_K,
      semanticWeight: options.searchOptions?.semanticWeight ?? RRF_SEMANTIC_WEIGHT,
      keywordWeight: options.searchOptions?.keywordWeight ?? RRF_KEYWORD_WEIGHT,
      keywordMinRatio: KEYWORD_MIN_RATIO,
      minSimilarity: MIN_SIMILARITY,
    },
    issues,
    queries,
  };
}
