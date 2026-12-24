import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bm25Index, queryTerms, tokenize } from '@/lib/bm25';
import {
  DEFAULT_SEARCH_LIMIT,
  MIN_SIMILARITY,
  RRF_K,
  RRF_KEYWORD_WEIGHT,
  SearchError,
  cosineSimilarity,
  formatMatchScores,
  hybridSearch,
  keywordSearch,
  matchModeLabel,
  semanticSearch,
  type SearchContent,
  type SearchMatch,
} from '@/lib/search';
import { EmbeddingError, embeddingClient } from '@/lib/embeddings';
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL_ID } from '@/lib/embeddingConfig';
import {
  DEFAULT_SEARCH_FILTERS,
  documentMatchesFilters,
  filterMatches,
  getDateBounds,
  isFilterActive,
  nextVisibleCount,
  sliceForLoadMore,
  sortMatches,
} from '@/lib/searchFilters';
import {
  buildHighlightPattern,
  buildHighlightedSnippet,
  findFirstKeywordIndex,
  highlightTerms,
  makeSnippet,
  splitHighlightedText,
} from '@/lib/highlight';
import type { ChunkEmbedding, DocumentFile, FileKind, TextChunk } from '@/types';

function makeDocument(
  id: string,
  workspaceId: string,
  name: string,
  kind: FileKind,
  addedAt: string,
): DocumentFile {
  return { id, workspaceId, name, kind, size: 100, addedAt };
}

function makeChunk(document: DocumentFile, index: number, text: string): TextChunk {
  return {
    id: `${document.id}:${index}`,
    documentId: document.id,
    documentName: document.name,
    page: 1,
    index,
    start: index * 100,
    end: index * 100 + text.length,
    text,
  };
}

function makeVector(values: number[]): Float32Array {
  const vector = new Float32Array(EMBEDDING_DIMENSIONS);
  values.forEach((value, index) => {
    vector[index] = value;
  });
  return vector;
}

function makeEmbedding(
  document: DocumentFile,
  chunk: TextChunk,
  vector: Float32Array,
): ChunkEmbedding {
  return {
    chunkId: chunk.id,
    documentId: document.id,
    chunkIndex: chunk.index,
    model: EMBEDDING_MODEL_ID,
    dimensions: EMBEDDING_DIMENSIONS,
    vector,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

const docA = makeDocument('a', 'w1', 'alpha.txt', 'txt', '2026-01-10T00:00:00.000Z');
const docB = makeDocument('b', 'w1', 'beta.md', 'md', '2026-02-10T00:00:00.000Z');
const docC = makeDocument('c', 'w2', 'gamma.pdf', 'pdf', '2026-03-10T00:00:00.000Z');
const docD = makeDocument('d', 'w2', 'delta.txt', 'txt', 'not-a-date');

const chunkA = makeChunk(docA, 0, 'alpha beta');
const chunkB = makeChunk(docB, 0, 'alpha beta alpha');
const chunkC = makeChunk(docC, 0, 'alpha gamma delta');
const chunkD = makeChunk(docD, 0, 'unrelated words');

const vectorE0 = makeVector([1]);
const vectorE1 = makeVector([0, 1]);

const documents = [docA, docB, docC, docD];
const content: SearchContent = {
  chunks: [chunkA, chunkB, chunkC, chunkD],
  embeddings: [
    makeEmbedding(docA, chunkA, vectorE0),
    makeEmbedding(docB, chunkB, vectorE1),
    makeEmbedding(docC, chunkC, vectorE0),
  ],
};

function mockQueryEmbedding(vector: Float32Array) {
  return vi.spyOn(embeddingClient, 'embed').mockResolvedValue({
    vectors: [vector],
    dimensions: EMBEDDING_DIMENSIONS,
    backend: 'wasm',
    model: EMBEDDING_MODEL_ID,
    attempts: 1,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('BM25 keyword ranking', () => {
  it('lowercases, removes stopwords and stems simple plurals', () => {
    expect(tokenize('The RATES of a fast API are 100.')).toEqual(['rate', 'fast', 'api', '100']);
    expect(queryTerms('rate rates Rate')).toEqual(['rate']);
    expect(tokenize('a an the of')).toEqual([]);
    expect(tokenize('status analysis')).toEqual(['status', 'analysis']);
  });

  it('ranks rare and repeated terms above common terms', () => {
    const index = new Bm25Index([
      { id: 'one', text: 'alpha alpha alpha shared' },
      { id: 'two', text: 'alpha beta shared' },
      { id: 'three', text: 'gamma delta shared' },
      { id: 'empty', text: 'the and of' },
    ]);
    expect(index.size).toBe(3);
    expect(index.search('')).toEqual([]);
    expect(index.search('the of')).toEqual([]);

    const beta = index.search('beta');
    expect(beta).toHaveLength(1);
    expect(beta[0]).toMatchObject({ id: 'two', rank: 1, matchedTerms: ['beta'] });
    expect(beta[0].score).toBeGreaterThan(0);

    const alpha = index.search('alpha');
    expect(alpha.map((hit) => hit.id)).toEqual(['one', 'two']);
    expect(alpha[0].rank).toBe(1);
    expect(alpha[0].score).toBeGreaterThan(alpha[1].score);
    expect(alpha[0].matchedTerms).toEqual(['alpha']);

    expect(index.search('alpha', 1).map((hit) => hit.id)).toEqual(['one']);
    expect(index.search('alpha', 0)).toEqual([]);
    expect(new Bm25Index([]).search('alpha')).toEqual([]);
  });

  it('combines terms and keeps input order for equal scores', () => {
    const index = new Bm25Index([
      { id: 'first', text: 'red green' },
      { id: 'second', text: 'red green' },
      { id: 'third', text: 'red blue red' },
    ]);
    const hits = index.search('red green');
    expect(hits.map((hit) => hit.id)).toEqual(['first', 'second', 'third']);
    expect([...hits[0].matchedTerms].sort()).toEqual(['green', 'red']);
    expect(hits[2].matchedTerms).toEqual(['red']);
  });
});

describe('cosine similarity', () => {
  it('handles parallel, opposite, orthogonal and invalid vectors', () => {
    expect(cosineSimilarity(makeVector([1, 0]), makeVector([2, 0]))).toBeCloseTo(1);
    expect(cosineSimilarity(makeVector([1, 0]), makeVector([-1, 0]))).toBeCloseTo(-1);
    expect(cosineSimilarity(makeVector([1, 0]), makeVector([0, 1]))).toBe(0);
    expect(cosineSimilarity(makeVector([0, 0]), makeVector([1, 0]))).toBe(0);
    expect(cosineSimilarity(makeVector([]), makeVector([]))).toBe(0);
    expect(cosineSimilarity(new Float32Array(3), new Float32Array(4))).toBe(0);
  });
});

describe('keyword search', () => {
  it('rejects an empty query', async () => {
    await expect(keywordSearch('   ', documents, { content })).rejects.toBeInstanceOf(SearchError);
  });

  it('ranks keyword hits, reports counts and honors the limit', async () => {
    const outcome = await keywordSearch('alpha', documents, { content });
    expect(outcome.query).toBe('alpha');
    expect(outcome.scope).toBe('all');
    expect(outcome.scopeDocumentCount).toBe(4);
    expect(outcome.searchedChunkCount).toBe(4);
    expect(outcome.embeddedDocumentCount).toBe(3);
    expect(outcome.skippedDocumentCount).toBe(1);
    expect(outcome.matches.map((match) => match.chunk.id)).toEqual(['b:0', 'a:0', 'c:0']);
    expect(outcome.matches.every((match) => match.mode === 'keyword')).toBe(true);
    expect(outcome.matches[0]).toMatchObject({
      keywordRank: 1,
      semanticRank: null,
      semanticScore: null,
      rrfScore: null,
    });
    expect(outcome.matches[0].score).toBeCloseTo(outcome.matches[0].keywordScore ?? 0);
    expect(formatMatchScores(outcome.matches[0])).toBe(
      `Keywords ${outcome.matches[0].keywordScore?.toFixed(2)}`,
    );
    expect(matchModeLabel(outcome.matches[0].mode)).toBe('Matched by keywords');

    const limited = await keywordSearch('alpha', documents, { content, limit: 1 });
    expect(limited.matches).toHaveLength(1);
    expect(limited.matches[0].chunk.id).toBe('b:0');

    const clamped = await keywordSearch('alpha', documents, { content, limit: 0 });
    expect(clamped.matches).toHaveLength(1);
  });

  it('scopes by workspace and document', async () => {
    const byWorkspace = await keywordSearch('alpha', documents, {
      content,
      workspaceId: 'w2',
    });
    expect(byWorkspace.scope).toBe('w2');
    expect(byWorkspace.matches.map((match) => match.chunk.id)).toEqual(['c:0']);
    expect(byWorkspace.scopeDocumentCount).toBe(2);

    const byDocument = await keywordSearch('alpha', documents, {
      content,
      documentId: 'a',
    });
    expect(byDocument.documentId).toBe('a');
    expect(byDocument.matches.map((match) => match.chunk.id)).toEqual(['a:0']);

    const none = await keywordSearch('alpha', documents, {
      content,
      workspaceId: 'missing',
    });
    expect(none.matches).toEqual([]);
    expect(none.scopeDocumentCount).toBe(0);
  });

  it('returns no matches for stopword-only queries and empty content', async () => {
    const stopwords = await keywordSearch('the and of', documents, { content });
    expect(stopwords.matches).toEqual([]);
    const empty = await keywordSearch('alpha', documents, {
      content: { chunks: [], embeddings: [] },
    });
    expect(empty.matches).toEqual([]);
    expect(empty.searchedChunkCount).toBe(0);
  });

  it('ignores chunks that have no document in scope or content', async () => {
    const orphan = makeChunk(makeDocument('orphan', 'w1', 'orphan.txt', 'txt', ''), 0, 'alpha');
    const outcome = await keywordSearch('alpha', documents, {
      content: { chunks: [...content.chunks, orphan, { ...chunkA, id: 'ghost' }], embeddings: [] },
    });
    expect(outcome.searchedChunkCount).toBe(5);
    expect(outcome.matches.some((match) => match.chunk.id === orphan.id)).toBe(false);
  });
});

describe('semantic search', () => {
  it('does not call the model when no chunk has an embedding', async () => {
    const spy = mockQueryEmbedding(vectorE0);
    const outcome = await semanticSearch('anything', documents, {
      content: { chunks: content.chunks, embeddings: [] },
    });
    expect(outcome.matches).toEqual([]);
    expect(outcome.embeddedChunkCount).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });

  it('ranks by cosine similarity and filters with minScore', async () => {
    const spy = mockQueryEmbedding(vectorE0);
    const outcome = await semanticSearch('meaning query', documents, { content });
    expect(spy).toHaveBeenCalledWith(['meaning query'], expect.any(Object));
    expect(outcome.matches.map((match) => match.chunk.id)).toEqual(['a:0', 'c:0']);
    expect(outcome.matches.every((match) => match.mode === 'semantic')).toBe(true);
    expect(outcome.matches[0]).toMatchObject({
      semanticRank: null,
      keywordRank: null,
      keywordScore: null,
      rrfScore: null,
    });
    expect(outcome.matches[0].semanticScore).toBeCloseTo(1);
    expect(outcome.matches[0].score).toBeCloseTo(1);
    expect(formatMatchScores(outcome.matches[0])).toBe('Similarity 1.000');
    expect(matchModeLabel('semantic')).toBe('Matched by meaning');

    const onlyB = await semanticSearch('meaning query', documents, {
      content: {
        chunks: [chunkB],
        embeddings: [makeEmbedding(docB, chunkB, vectorE1)],
      },
      minScore: MIN_SIMILARITY,
    });
    expect(onlyB.matches).toEqual([]);

    const withZero = await semanticSearch('meaning query', documents, {
      content: {
        chunks: [chunkB],
        embeddings: [makeEmbedding(docB, chunkB, vectorE1)],
      },
      minScore: -1,
    });
    expect(withZero.matches).toHaveLength(1);
    expect(withZero.matches[0].score).toBeCloseTo(0);
  });

  it('drops invalid saved embeddings', async () => {
    mockQueryEmbedding(vectorE0);
    const invalid = [
      { ...makeEmbedding(docA, chunkA, vectorE0), dimensions: 128 },
      { ...makeEmbedding(docB, chunkB, vectorE1), vector: [1, 0] as unknown as Float32Array },
      { ...makeEmbedding(docC, chunkC, vectorE0), vector: new Float32Array([1, 0]) },
    ];
    const outcome = await semanticSearch('query', documents, {
      content: { chunks: content.chunks, embeddings: invalid },
    });
    expect(outcome.embeddedChunkCount).toBe(0);
    expect(outcome.matches).toEqual([]);
  });

  it('scopes semantic search by workspace and document', async () => {
    const spy = mockQueryEmbedding(vectorE0);
    const outcome = await semanticSearch('query', documents, {
      content,
      workspaceId: 'w2',
    });
    expect(outcome.matches.map((match) => match.chunk.id)).toEqual(['c:0']);

    const byDoc = await semanticSearch('query', documents, {
      content,
      documentId: 'a',
    });
    expect(byDoc.matches.map((match) => match.chunk.id)).toEqual(['a:0']);
    expect(byDoc.scopeDocumentCount).toBe(1);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('wraps embedding failures in SearchError', async () => {
    vi.spyOn(embeddingClient, 'embed').mockRejectedValueOnce(
      new EmbeddingError('The model is unavailable.'),
    );
    await expect(semanticSearch('query', documents, { content })).rejects.toThrow(
      'The model is unavailable.',
    );
  });
});

describe('hybrid search', () => {
  it('merges keyword and semantic hits with reciprocal rank fusion', async () => {
    const spy = mockQueryEmbedding(vectorE0);
    const outcome = await hybridSearch('alpha', documents, { content });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(outcome.matches.map((match) => match.chunk.id)).toEqual(['a:0', 'c:0', 'b:0']);
    expect(outcome.matches.map((match) => match.mode)).toEqual(['both', 'both', 'keyword']);

    const matchA = outcome.matches[0];
    expect(matchA.semanticRank).toBe(1);
    expect(matchA.keywordRank).toBe(2);
    expect(matchA.semanticScore).toBeCloseTo(1);
    expect(matchA.rrfScore).toBeCloseTo(1 / (RRF_K + 1) + RRF_KEYWORD_WEIGHT / (RRF_K + 2));
    expect(matchA.score).toBeCloseTo(matchA.rrfScore ?? 0);
    expect(formatMatchScores(matchA)).toContain('Combined');
    expect(formatMatchScores(matchA)).toContain('Meaning 1.000');
    expect(formatMatchScores(matchA)).toContain('Keywords');
    expect(matchModeLabel('both')).toBe('Matched by keywords and meaning');

    const matchB = outcome.matches[2];
    expect(matchB.semanticScore).toBeNull();
    expect(matchB.semanticRank).toBeNull();
    expect(matchB.keywordRank).toBe(1);
    expect(matchB.rrfScore).toBeCloseTo(RRF_KEYWORD_WEIGHT / (RRF_K + 1));

    const matchC = outcome.matches[1];
    expect(matchC.semanticRank).toBe(2);
    expect(matchC.keywordRank).toBe(3);
    expect(matchC.rrfScore).toBeCloseTo(1 / (RRF_K + 2) + RRF_KEYWORD_WEIGHT / (RRF_K + 3));
  });

  it('uses custom RRF weights and constant', async () => {
    mockQueryEmbedding(vectorE0);
    const defaultOutcome = await hybridSearch('alpha', documents, { content });
    expect(defaultOutcome.matches[0].chunk.id).toBe('a:0');

    const keywordHeavy = await hybridSearch('alpha', documents, {
      content,
      keywordWeight: 100,
      semanticWeight: 1,
      rrfK: 60,
    });
    expect(keywordHeavy.matches.map((match) => match.chunk.id)).toEqual(['b:0', 'a:0', 'c:0']);
    expect(keywordHeavy.matches[0].rrfScore).toBeCloseTo(100 / 61);

    const limitOne = await hybridSearch('alpha', documents, { content, limit: 1 });
    expect(limitOne.matches).toHaveLength(1);
    expect(limitOne.matches[0].chunk.id).toBe('a:0');
  });

  it('falls back to keyword results without embeddings and does not call the model', async () => {
    const spy = mockQueryEmbedding(vectorE0);
    const outcome = await hybridSearch('alpha', documents, {
      content: { chunks: content.chunks, embeddings: [] },
    });
    expect(spy).not.toHaveBeenCalled();
    expect(outcome.matches.map((match) => match.chunk.id)).toEqual(['b:0', 'a:0', 'c:0']);
    expect(outcome.matches.every((match) => match.mode === 'keyword')).toBe(true);
    expect(outcome.matches[0].rrfScore).toBeCloseTo(RRF_KEYWORD_WEIGHT / (RRF_K + 1));
    expect(outcome.embeddedDocumentCount).toBe(0);
    expect(outcome.skippedDocumentCount).toBe(4);
  });

  it('respects scope and similarity threshold in hybrid search', async () => {
    mockQueryEmbedding(vectorE0);
    const scoped = await hybridSearch('alpha', documents, {
      content,
      workspaceId: 'w2',
    });
    expect(scoped.matches.map((match) => match.chunk.id)).toEqual(['c:0']);
    expect(scoped.scopeDocumentCount).toBe(2);

    const byDocument = await hybridSearch('alpha', documents, {
      content,
      documentId: 'b',
    });
    expect(byDocument.matches.map((match) => match.chunk.id)).toEqual(['b:0']);
    expect(byDocument.matches[0].semanticScore).toBeNull();
    expect(byDocument.embeddedChunkCount).toBe(1);

    const noSemantic = await hybridSearch('alpha', documents, {
      content,
      minScore: 1.01,
    });
    expect(noSemantic.matches.map((match) => match.chunk.id)).toEqual(['b:0', 'a:0', 'c:0']);
    expect(noSemantic.matches.every((match) => match.mode === 'keyword')).toBe(true);
    expect(noSemantic.matches.every((match) => match.semanticScore === null)).toBe(true);
  });

  it('returns no matches when scope has no chunks and rejects empty query', async () => {
    const spy = mockQueryEmbedding(vectorE0);
    const empty = await hybridSearch('alpha', documents, {
      content: { chunks: [], embeddings: [] },
    });
    expect(empty.matches).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    await expect(hybridSearch('  ', documents, { content })).rejects.toBeInstanceOf(SearchError);
  });

  it('reports a default search limit for callers', () => {
    expect(DEFAULT_SEARCH_LIMIT).toBe(8);
  });
});

describe('search filters and sorting', () => {
  const now = new Date(2026, 5, 15, 12, 0, 0);

  it('computes date bounds for relative and custom filters', () => {
    expect(getDateBounds({ ...DEFAULT_SEARCH_FILTERS }, now)).toEqual({ start: null, end: null });
    expect(getDateBounds({ ...DEFAULT_SEARCH_FILTERS, dateFilter: '7d' }, now).start).toBe(
      now.getTime() - 7 * 24 * 60 * 60 * 1000,
    );
    expect(getDateBounds({ ...DEFAULT_SEARCH_FILTERS, dateFilter: 'year' }, now).start).toBe(
      new Date(2026, 0, 1).getTime(),
    );
    expect(
      getDateBounds(
        { ...DEFAULT_SEARCH_FILTERS, dateFilter: 'custom', dateFrom: '2026-06-01', dateTo: '2026-06-14' },
        now,
      ),
    ).toEqual({
      start: new Date(2026, 5, 1).getTime(),
      end: new Date(2026, 5, 15).getTime(),
    });
    expect(
      getDateBounds(
        { ...DEFAULT_SEARCH_FILTERS, dateFilter: 'custom', dateFrom: 'bad', dateTo: '2026-02-30' },
        now,
      ),
    ).toEqual({ start: null, end: null });
  });

  it('matches file type and date filters', () => {
    const doc = { kind: 'txt' as const, addedAt: new Date(2026, 5, 14, 12).toISOString() };
    expect(documentMatchesFilters(doc, DEFAULT_SEARCH_FILTERS, now)).toBe(true);
    expect(documentMatchesFilters(doc, { ...DEFAULT_SEARCH_FILTERS, fileType: 'pdf' }, now)).toBe(false);
    expect(documentMatchesFilters(doc, { ...DEFAULT_SEARCH_FILTERS, dateFilter: '7d' }, now)).toBe(true);
    expect(
      documentMatchesFilters(
        { ...doc, addedAt: new Date(2026, 5, 1, 12).toISOString() },
        { ...DEFAULT_SEARCH_FILTERS, dateFilter: '7d' },
        now,
      ),
    ).toBe(false);
    expect(
      documentMatchesFilters(
        doc,
        { ...DEFAULT_SEARCH_FILTERS, dateFilter: 'custom', dateFrom: '2026-06-14', dateTo: '2026-06-14' },
        now,
      ),
    ).toBe(true);
    expect(
      documentMatchesFilters(
        { ...doc, addedAt: new Date(2026, 5, 15, 0, 0, 0).toISOString() },
        { ...DEFAULT_SEARCH_FILTERS, dateFilter: 'custom', dateFrom: '2026-06-14', dateTo: '2026-06-14' },
        now,
      ),
    ).toBe(false);
    expect(
      documentMatchesFilters({ ...doc, addedAt: 'bad date' }, { ...DEFAULT_SEARCH_FILTERS, fileType: 'txt' }, now),
    ).toBe(true);
    expect(
      documentMatchesFilters({ ...doc, addedAt: 'bad date' }, { ...DEFAULT_SEARCH_FILTERS, dateFilter: '7d' }, now),
    ).toBe(false);
  });

  it('filters matches without changing their order', () => {
    const matches: SearchMatch[] = [
      {
        chunk: chunkA,
        document: docA,
        score: 1,
        mode: 'keyword',
        semanticScore: null,
        keywordScore: 1,
        semanticRank: null,
        keywordRank: 1,
        rrfScore: null,
      },
      {
        chunk: chunkC,
        document: docC,
        score: 0.5,
        mode: 'keyword',
        semanticScore: null,
        keywordScore: 0.5,
        semanticRank: null,
        keywordRank: 2,
        rrfScore: null,
      },
    ];
    expect(filterMatches(matches, { ...DEFAULT_SEARCH_FILTERS, fileType: 'pdf' }, now)).toEqual([
      matches[1],
    ]);
    expect(
      filterMatches(
        matches,
        {
          ...DEFAULT_SEARCH_FILTERS,
          dateFilter: 'custom',
          dateFrom: '2026-03-01',
          dateTo: '2026-03-31',
        },
        now,
      ),
    ).toEqual([matches[1]]);
  });

  it('sorts by date and keeps relevance order for ties and invalid dates', () => {
    const matches: SearchMatch[] = [docA, docD, docC, docB].map((doc, index) => ({
      chunk: makeChunk(doc, 0, `text ${index}`),
      document: doc,
      score: 1 - index * 0.1,
      mode: 'keyword',
      semanticScore: null,
      keywordScore: 1,
      semanticRank: null,
      keywordRank: index + 1,
      rrfScore: null,
    }));
    expect(sortMatches(matches, 'relevance').map((match) => match.document.id)).toEqual([
      'a',
      'd',
      'c',
      'b',
    ]);
    expect(sortMatches(matches, 'newest').map((match) => match.document.id)).toEqual([
      'c',
      'b',
      'a',
      'd',
    ]);
    expect(sortMatches(matches, 'oldest').map((match) => match.document.id)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);

    const tied = matches.map((match, index) =>
      index < 2
        ? { ...match, document: { ...match.document, addedAt: '2026-01-01T00:00:00.000Z' } }
        : match,
    );
    expect(sortMatches(tied, 'newest').slice(-2).map((match) => match.document.id)).toEqual([
      'a',
      'd',
    ]);
  });

  it('paginates results safely', () => {
    const items = [1, 2, 3, 4, 5];
    expect(sliceForLoadMore(items, 2)).toEqual({
      items: [1, 2],
      shown: 2,
      total: 5,
      hasMore: true,
    });
    expect(sliceForLoadMore(items, 10)).toEqual({
      items,
      shown: 5,
      total: 5,
      hasMore: false,
    });
    expect(sliceForLoadMore(items, Number.NaN)).toEqual({
      items: [],
      shown: 0,
      total: 5,
      hasMore: true,
    });
    expect(nextVisibleCount(0, 25)).toBe(10);
    expect(nextVisibleCount(10, 25)).toBe(20);
    expect(nextVisibleCount(20, 25)).toBe(25);
    expect(nextVisibleCount(0, -5)).toBe(0);
    expect(nextVisibleCount(0, 5, 0)).toBe(1);
    expect(nextVisibleCount(Number.NaN, 5, Number.NaN)).toBe(5);
  });

  it('detects active filters', () => {
    expect(isFilterActive(DEFAULT_SEARCH_FILTERS)).toBe(false);
    expect(isFilterActive({ ...DEFAULT_SEARCH_FILTERS, fileType: 'pdf' })).toBe(true);
    expect(isFilterActive({ ...DEFAULT_SEARCH_FILTERS, dateFilter: '7d' })).toBe(true);
  });
});

describe('search highlight and snippets', () => {
  it('finds same terms as BM25 and falls back for stopword-only queries', () => {
    expect(highlightTerms('Privacy policies')).toEqual(['privacy', 'policie']);
    expect(highlightTerms('the of')).toEqual(['the', 'of']);
    expect(highlightTerms('a')).toEqual([]);
    expect(buildHighlightPattern('a')).toBeNull();
  });

  it('highlights whole words and simple plurals and rebuilds the original text', () => {
    const text = 'Rate rated rates rate. A rating and rates.';
    const segments = splitHighlightedText(text, 'rate');
    expect(segments.map((segment) => segment.text).join('')).toBe(text);
    expect(segments.filter((segment) => segment.highlighted).map((segment) => segment.text)).toEqual([
      'Rate',
      'rates',
      'rate',
      'rates',
    ]);
    expect(findFirstKeywordIndex(text, 'rate')).toBe(0);
    expect(findFirstKeywordIndex(text, 'missing')).toBe(-1);
    expect(splitHighlightedText('', 'rate')).toEqual([]);
    expect(splitHighlightedText('plain text', 'a')).toEqual([
      { text: 'plain text', highlighted: false },
    ]);
  });

  it('highlights mixed-case and non-ASCII terms', () => {
    const segments = splitHighlightedText('Café CAFÉ cafe', 'café');
    expect(segments.map((segment) => segment.text).join('')).toBe('Café CAFÉ cafe');
    expect(segments.filter((segment) => segment.highlighted).map((segment) => segment.text)).toEqual([
      'Café',
      'CAFÉ',
    ]);
  });

  it('builds short snippets around the first match', () => {
    const prefix = 'filler words '.repeat(80);
    const text = `${prefix}privacy policy details ${'more words '.repeat(50)}`;
    const snippet = makeSnippet(text, 'privacy', 120);
    expect(snippet.length).toBeLessThanOrEqual(122);
    expect(snippet).toContain('privacy');
    expect(snippet.startsWith('…')).toBe(true);
    expect(snippet.endsWith('…')).toBe(true);
    expect(findFirstKeywordIndex(snippet, 'privacy')).toBeGreaterThan(0);

    expect(makeSnippet('  short   text  ', 'missing')).toBe('short text');
    expect(makeSnippet('some text', 'some', 0)).toBe('');
    expect(makeSnippet('some text', 'some', -5)).toBe('');

    const longText = 'word '.repeat(200);
    const snippetNoMatch = makeSnippet(longText, 'missing', 50);
    expect(snippetNoMatch.length).toBeLessThanOrEqual(52);
    expect(snippetNoMatch.endsWith('…')).toBe(true);
  });

  it('produces highlighted snippet segments', () => {
    const text = `${'filler '.repeat(40)}The privacy policy is simple. ${'end '.repeat(40)}`;
    const segments = buildHighlightedSnippet(text, 'privacy', 100);
    expect(segments.map((segment) => segment.text).join('')).toContain('privacy');
    expect(
      segments.some((segment) => segment.highlighted && segment.text.toLowerCase() === 'privacy'),
    ).toBe(true);
  });
});
