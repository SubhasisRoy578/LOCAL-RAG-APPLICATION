import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractDocument } from '@/lib/extract';
import {
  clearAllContent,
  getChunkEmbeddings,
  getDocumentContent,
  saveChunkEmbeddings,
  saveDocumentContent,
} from '@/lib/db';
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL_ID } from '@/lib/embeddingConfig';
import { embeddingClient } from '@/lib/embeddings';
import { hybridSearch, keywordSearch } from '@/lib/search';
import { AnswerCancelledError, buildExtractiveAnswer } from '@/lib/answer';
import {
  compareDocuments,
  extractDocumentInsights,
  summarizeDocument,
  type InsightCitation,
} from '@/lib/insights';
import type { ChunkEmbedding, DocumentFile, FileKind, TextChunk } from '@/types';

interface FixtureDocument {
  document: DocumentFile;
  chunks: TextChunk[];
  storedChunks: TextChunk[];
}

const FIXTURE_DIR = path.resolve(process.cwd(), 'tests/fixtures');

function fixtureText(name: string): string {
  return fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf8');
}

async function processFixture(id: string, name: string): Promise<FixtureDocument> {
  const content = fixtureText(name);
  const kind: FileKind = name.endsWith('.md') ? 'md' : 'txt';
  const file = new File([content], name, {
    type: kind === 'md' ? 'text/markdown' : 'text/plain',
  });
  const extracted = await extractDocument(file, kind);
  const document: DocumentFile = {
    id,
    name,
    kind,
    size: file.size,
    workspaceId: 'w1',
    addedAt: '2026-01-01T00:00:00.000Z',
    status: 'ready',
    pageCount: extracted.pageCount,
    chunkCount: extracted.chunks.length,
    charCount: extracted.charCount,
  };
  const chunks: TextChunk[] = extracted.chunks.map((chunk) => ({
    id: `${document.id}:${chunk.index}`,
    documentId: document.id,
    documentName: document.name,
    page: chunk.page,
    index: chunk.index,
    start: chunk.start,
    end: chunk.end,
    text: chunk.text,
  }));
  await saveDocumentContent(
    {
      documentId: document.id,
      documentName: document.name,
      text: extracted.text,
      pages: extracted.pages,
      extractedAt: document.addedAt,
    },
    chunks,
  );
  const stored = await getDocumentContent(document.id);
  return { document, chunks, storedChunks: stored.chunks };
}

function expectExactCitation(citation: InsightCitation, chunks: TextChunk[], documentId: string) {
  const chunk = chunks.find((item) => item.id === citation.chunkId);
  expect(chunk, `citation chunk ${citation.chunkId} must exist in saved chunks`).toBeDefined();
  expect(citation.documentId).toBe(documentId);
  expect(chunk!.documentId).toBe(documentId);
  expect(citation.page).toBe(chunk!.page);
  expect(citation.chunkIndex).toBe(chunk!.index);
  expect(citation.quote.length).toBeGreaterThan(0);
  expect(chunk!.text).toContain(citation.quote);
}

function makeVector(values: number[]): Float32Array {
  const vector = new Float32Array(EMBEDDING_DIMENSIONS);
  values.forEach((value, index) => {
    vector[index] = value;
  });
  return vector;
}

function embeddingsFor(
  chunks: TextChunk[],
  vector: Float32Array,
): ChunkEmbedding[] {
  return chunks.map((chunk) => ({
    chunkId: chunk.id,
    documentId: chunk.documentId,
    chunkIndex: chunk.index,
    model: EMBEDDING_MODEL_ID,
    dimensions: EMBEDDING_DIMENSIONS,
    vector,
    createdAt: '2026-01-01T00:00:00.000Z',
  }));
}

function mockQueryEmbedding(vector: Float32Array) {
  return vi.spyOn(embeddingClient, 'embed').mockResolvedValue({
    vectors: [vector],
    dimensions: EMBEDDING_DIMENSIONS,
    backend: 'wasm',
    model: EMBEDDING_MODEL_ID,
    attempts: 1,
  });
}

let apiDoc: FixtureDocument;
let billingDoc: FixtureDocument;
let securityDoc: FixtureDocument;

beforeEach(async () => {
  await clearAllContent();
  apiDoc = await processFixture('doc-api', 'api-guide.txt');
  billingDoc = await processFixture('doc-billing', 'billing-policy.md');
  securityDoc = await processFixture('doc-security', 'security-overview.md');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('document insights on real saved documents', () => {
  it('uses real extracted text and saved chunks from IndexedDB', () => {
    expect(apiDoc.storedChunks.length).toBeGreaterThan(0);
    expect(apiDoc.storedChunks.map((chunk) => chunk.text).join('\n')).toContain(
      'The API token limit is 100 requests per minute for every account.',
    );
    expect(billingDoc.storedChunks.length).toBeGreaterThan(0);
    expect(securityDoc.storedChunks.length).toBeGreaterThan(0);
  });

  it('extracts a summary, topics, keywords and key facts with exact citations', async () => {
    const { chunks } = await getDocumentContent('doc-api');
    const insights = extractDocumentInsights(apiDoc.document, chunks);

    expect(insights.chunkCount).toBe(chunks.length);
    expect(insights.sentenceCount).toBeGreaterThan(0);

    expect(insights.summary.method).toBe('extractive');
    expect(insights.summary.sentences.length).toBeGreaterThan(0);
    expect(insights.summary.sentences.length).toBeLessThanOrEqual(4);
    const summaryText = insights.summary.sentences.map((sentence) => sentence.text).join(' ');
    expect(summaryText).toContain('100 requests per minute');
    expect(summaryText).not.toContain('# API Guide');
    expect(insights.summary.note).toBeNull();
    for (const sentence of insights.summary.sentences) {
      expect(sentence.citations).toHaveLength(1);
      expectExactCitation(sentence.citations[0], chunks, 'doc-api');
      expect(chunks.some((chunk) => chunk.text.includes(sentence.text))).toBe(true);
    }

    expect(insights.keywords.length).toBeGreaterThan(0);
    const keywordTerms = insights.keywords.map((keyword) => keyword.term.toLowerCase());
    expect(keywordTerms).toContain('api');
    for (const keyword of insights.keywords) {
      expect(keyword.count).toBeGreaterThan(0);
      expectExactCitation(keyword.citation, chunks, 'doc-api');
    }

    expect(insights.topics.length).toBeGreaterThan(0);
    for (const topic of insights.topics) {
      expect(topic.term.length).toBeGreaterThan(0);
      expectExactCitation(topic.citation, chunks, 'doc-api');
    }

    expect(insights.keyFacts.length).toBeGreaterThan(0);
    expect(insights.keyFacts.length).toBeLessThanOrEqual(5);
    for (const fact of insights.keyFacts) {
      expect(fact.reason.length).toBeGreaterThan(0);
      expectExactCitation(fact.citation, chunks, 'doc-api');
    }
    expect(insights.keyFacts.some((fact) => fact.text.includes('100 requests per minute'))).toBe(
      true,
    );
  });

  it('returns a clear empty result when a document has no saved text', () => {
    const insights = extractDocumentInsights(apiDoc.document, []);
    expect(insights.summary.sentences).toEqual([]);
    expect(insights.summary.note).toContain('No saved text chunks');
    expect(insights.keywords).toEqual([]);
    expect(insights.topics).toEqual([]);
    expect(insights.keyFacts).toEqual([]);
    expect(insights.sentenceCount).toBe(0);
  });

  it('builds an extractive summary without a model and keeps quotes exact', async () => {
    const { chunks } = await getDocumentContent('doc-billing');
    const summary = await summarizeDocument(billingDoc.document, chunks);
    expect(summary.method).toBe('extractive');
    expect(summary.documentId).toBe('doc-billing');
    expect(summary.sentences.length).toBeGreaterThan(0);
    const text = summary.sentences.map((sentence) => sentence.text).join(' ');
    expect(text).toContain('50 requests per minute');
    for (const sentence of summary.sentences) {
      expectExactCitation(sentence.citations[0], chunks, 'doc-billing');
    }

    const withoutGenerator = await summarizeDocument(billingDoc.document, chunks, {
      useLocalModel: true,
    });
    expect(withoutGenerator.method).toBe('extractive');
    expect(withoutGenerator.note).toContain('local answer model is not available');
  });
});

describe('local AI summaries with grounding checks', () => {
  it('accepts verified local model sentences with citations', async () => {
    const { chunks } = await getDocumentContent('doc-api');
    const summary = await summarizeDocument(apiDoc.document, chunks, {
      useLocalModel: true,
      generator: async () =>
        'The API token limit is 100 requests per minute for every account [1].',
    });

    expect(summary.method).toBe('local-model');
    expect(summary.note).toBeNull();
    expect(summary.sentences).toHaveLength(1);
    expect(summary.sentences[0].text).toBe(
      'The API token limit is 100 requests per minute for every account.',
    );
    expect(summary.sentences[0].citations.length).toBeGreaterThan(0);
    for (const citation of summary.sentences[0].citations) {
      expectExactCitation(citation, chunks, 'doc-api');
    }
  });

  it('falls back to quoted text when the model invents a number', async () => {
    const { chunks } = await getDocumentContent('doc-api');
    const summary = await summarizeDocument(apiDoc.document, chunks, {
      useLocalModel: true,
      generator: async () => 'The API token limit is 999 requests per minute for every account [1].',
    });

    expect(summary.method).toBe('extractive');
    expect(summary.note).toContain('could not be verified');
    const text = summary.sentences.map((sentence) => sentence.text).join(' ');
    expect(text).not.toContain('999');
    expect(text).toContain('100 requests per minute');
  });

  it('drops unsupported model sentences and keeps verified ones', async () => {
    const { chunks } = await getDocumentContent('doc-api');
    const summary = await summarizeDocument(apiDoc.document, chunks, {
      useLocalModel: true,
      generator: async () =>
        'The API token limit is 100 requests per minute for every account [1]. Customers receive a free gift with every order [1].',
    });

    expect(summary.method).toBe('local-model');
    expect(summary.sentences).toHaveLength(1);
    expect(summary.sentences[0].text).toContain('100 requests per minute');
    expect(summary.note).toContain('left out');
  });

  it('falls back when the model returns no citations or NOT_ENOUGH_INFO', async () => {
    const { chunks } = await getDocumentContent('doc-api');
    const noCitation = await summarizeDocument(apiDoc.document, chunks, {
      useLocalModel: true,
      generator: async () => 'The API token limit is 100 requests per minute for every account.',
    });
    expect(noCitation.method).toBe('extractive');
    expect(noCitation.note).toContain('could not be verified');

    const notEnough = await summarizeDocument(apiDoc.document, chunks, {
      useLocalModel: true,
      generator: async () => 'NOT_ENOUGH_INFO',
    });
    expect(notEnough.method).toBe('extractive');
    expect(notEnough.note).toContain('could not be verified');
  });

  it('falls back when the model fails and stops on cancel', async () => {
    const { chunks } = await getDocumentContent('doc-api');
    const failed = await summarizeDocument(apiDoc.document, chunks, {
      useLocalModel: true,
      generator: async () => {
        throw new Error('worker stopped');
      },
    });
    expect(failed.method).toBe('extractive');
    expect(failed.note).toContain('could not create a summary');
    expect(failed.sentences.length).toBeGreaterThan(0);

    const abortError = new Error('stopped');
    abortError.name = 'AbortError';
    await expect(
      summarizeDocument(apiDoc.document, chunks, {
        useLocalModel: true,
        generator: async () => {
          throw abortError;
        },
      }),
    ).rejects.toBeInstanceOf(AnswerCancelledError);
  });
});

describe('document comparison on real saved documents', () => {
  it('finds shared topics, similar passages, different values and unique points', async () => {
    const [chunksA, chunksB] = await Promise.all([
      getDocumentContent('doc-api').then((result) => result.chunks),
      getDocumentContent('doc-billing').then((result) => result.chunks),
    ]);
    const comparison = compareDocuments(apiDoc.document, chunksA, billingDoc.document, chunksB);

    expect(comparison.documentA.id).toBe('doc-api');
    expect(comparison.documentB.id).toBe('doc-billing');
    expect(comparison.sentenceCountA).toBeGreaterThan(0);
    expect(comparison.sentenceCountB).toBeGreaterThan(0);
    expect(comparison.lexicalSimilarity).toBeGreaterThan(0.2);
    expect(comparison.lexicalSimilarity).toBeLessThanOrEqual(1);
    expect(comparison.embeddingSimilarity).toBeNull();
    expect(comparison.note).toContain('embeddings were not available');

    expect(comparison.sharedTopics.length).toBeGreaterThan(0);
    for (const topic of comparison.sharedTopics) {
      expect(topic.term.length).toBeGreaterThan(0);
      expectExactCitation(topic.left.citation, chunksA, 'doc-api');
      expectExactCitation(topic.right.citation, chunksB, 'doc-billing');
    }

    expect(comparison.similarities.length).toBeGreaterThan(0);
    for (const match of comparison.similarities) {
      expectExactCitation(match.left, chunksA, 'doc-api');
      expectExactCitation(match.right, chunksB, 'doc-billing');
      expect(match.textScore).toBeGreaterThanOrEqual(0.5);
      expect(match.meaningScore).toBeNull();
    }
    expect(
      comparison.similarities.some(
        (match) =>
          match.left.quote.includes('100 requests per minute') &&
          match.right.quote.includes('50 requests per minute'),
      ),
    ).toBe(true);

    const valueDiff = comparison.valueDifferences.find(
      (diff) => diff.leftValues.includes('100') && diff.rightValues.includes('50'),
    );
    expect(valueDiff).toBeDefined();
    expect(valueDiff!.rightValues).toContain('200');
    expectExactCitation(valueDiff!.left, chunksA, 'doc-api');
    expectExactCitation(valueDiff!.right, chunksB, 'doc-billing');
    expect(valueDiff!.left.quote).toContain('100 requests per minute');
    expect(valueDiff!.right.quote).toContain('50 requests per minute');

    expect(comparison.onlyInA.length).toBeGreaterThan(0);
    expect(comparison.onlyInB.length).toBeGreaterThan(0);
    for (const topic of comparison.onlyInA) {
      expectExactCitation(topic.citation, chunksA, 'doc-api');
    }
    for (const topic of comparison.onlyInB) {
      expectExactCitation(topic.citation, chunksB, 'doc-billing');
    }
    for (const point of comparison.onlyInAKeyPoints) {
      expectExactCitation(point.citation, chunksA, 'doc-api');
      expect(chunksA.some((chunk) => chunk.text.includes(point.text))).toBe(true);
    }
    for (const point of comparison.onlyInBKeyPoints) {
      expectExactCitation(point.citation, chunksB, 'doc-billing');
      expect(chunksB.some((chunk) => chunk.text.includes(point.text))).toBe(true);
    }
    expect(comparison.onlyInAKeyPoints.some((point) => point.text.includes('429'))).toBe(true);
    expect(comparison.onlyInBKeyPoints.some((point) => point.text.includes('Refunds'))).toBe(true);
  });

  it('uses saved chunk embeddings for meaning similarity when both documents have them', async () => {
    const chunksA = apiDoc.storedChunks;
    const chunksB = billingDoc.storedChunks;
    const comparison = compareDocuments(apiDoc.document, chunksA, billingDoc.document, chunksB, {
      embeddingsA: embeddingsFor(chunksA, makeVector([1, 0])),
      embeddingsB: embeddingsFor(chunksB, makeVector([1, 0])),
    });
    expect(comparison.embeddingSimilarity).toBeCloseTo(1);
    expect(comparison.note).toBeNull();
    for (const match of comparison.similarities) {
      expect(match.meaningScore).not.toBeNull();
      expect(match.meaningScore!).toBeCloseTo(1);
    }
  });

  it('compares a document with no shared facts without inventing similarities', async () => {
    const chunksA = apiDoc.storedChunks;
    const chunksC = securityDoc.storedChunks;
    const comparison = compareDocuments(
      apiDoc.document,
      chunksA,
      securityDoc.document,
      chunksC,
    );
    expect(comparison.lexicalSimilarity).toBeLessThan(0.3);
    for (const match of comparison.similarities) {
      expectExactCitation(match.left, chunksA, 'doc-api');
      expectExactCitation(match.right, chunksC, 'doc-security');
    }
    for (const diff of comparison.valueDifferences) {
      expectExactCitation(diff.left, chunksA, 'doc-api');
      expectExactCitation(diff.right, chunksC, 'doc-security');
    }
    expect(
      comparison.valueDifferences.some((diff) => diff.leftValues.includes('100')),
    ).toBe(false);
    expect(comparison.onlyInAKeyPoints.some((point) => point.text.includes('100 requests'))).toBe(
      true,
    );
    expect(
      comparison.onlyInBKeyPoints.some((point) => point.text.includes('audit log')),
    ).toBe(true);
  });
});

describe('multi-document search on real saved documents', () => {
  const documents = () => [apiDoc.document, billingDoc.document, securityDoc.document];
  const savedChunks = () => [
    ...apiDoc.storedChunks,
    ...billingDoc.storedChunks,
    ...securityDoc.storedChunks,
  ];

  it('searches only the selected documents by keyword', async () => {
    const selected = await keywordSearch('token limit', documents(), {
      documentIds: ['doc-api', 'doc-billing'],
    });
    expect(selected.documentIds).toEqual(['doc-api', 'doc-billing']);
    expect(selected.scopeDocumentCount).toBe(2);
    expect(selected.searchedChunkCount).toBe(2);
    expect(new Set(selected.matches.map((match) => match.document.id))).toEqual(
      new Set(['doc-api', 'doc-billing']),
    );
    for (const match of selected.matches) {
      expect(['doc-api', 'doc-billing']).toContain(match.document.id);
      const stored = savedChunks().find((chunk) => chunk.id === match.chunk.id);
      expect(stored?.text).toBe(match.chunk.text);
    }

    const one = await keywordSearch('token limit', documents(), {
      documentIds: ['doc-api'],
    });
    expect(one.documentIds).toEqual(['doc-api']);
    expect(one.scopeDocumentCount).toBe(1);
    expect(one.matches.map((match) => match.document.id)).toEqual(['doc-api']);

    const securityOnly = await keywordSearch('token limit', documents(), {
      documentIds: ['doc-security'],
    });
    expect(securityOnly.matches).toEqual([]);
    expect(securityOnly.scopeDocumentCount).toBe(1);

    const missing = await keywordSearch('token limit', documents(), {
      documentIds: ['missing-document'],
    });
    expect(missing.matches).toEqual([]);
    expect(missing.scopeDocumentCount).toBe(0);
  });

  it('combines keyword and meaning search across selected documents', async () => {
    await saveChunkEmbeddings([
      ...embeddingsFor(apiDoc.storedChunks, makeVector([1, 0])),
      ...embeddingsFor(billingDoc.storedChunks, makeVector([1, 0])),
      ...embeddingsFor(securityDoc.storedChunks, makeVector([0, 1])),
    ]);
    expect(await getChunkEmbeddings('doc-api')).toHaveLength(apiDoc.storedChunks.length);
    mockQueryEmbedding(makeVector([1, 0]));

    const both = await hybridSearch('token limit', documents(), {
      documentIds: ['doc-api', 'doc-billing'],
    });
    expect(both.documentIds).toEqual(['doc-api', 'doc-billing']);
    expect(both.scopeDocumentCount).toBe(2);
    expect(both.embeddedDocumentCount).toBe(2);
    expect(both.embeddedChunkCount).toBe(2);
    expect(both.skippedDocumentCount).toBe(0);
    expect(new Set(both.matches.map((match) => match.document.id))).toEqual(
      new Set(['doc-api', 'doc-billing']),
    );
    expect(both.matches.every((match) => match.mode === 'both')).toBe(true);

    const billingOnly = await hybridSearch('token limit', documents(), {
      documentIds: ['doc-billing'],
    });
    expect(billingOnly.documentIds).toEqual(['doc-billing']);
    expect(billingOnly.scopeDocumentCount).toBe(1);
    expect(billingOnly.embeddedDocumentCount).toBe(1);
    expect(billingOnly.matches.map((match) => match.document.id)).toEqual(['doc-billing']);

    const allowedIds = new Set(['doc-api', 'doc-billing']);
    const answer = buildExtractiveAnswer('token limit', both.matches);
    expect(answer.status).toBe('answered');
    expect(answer.citations.length).toBeGreaterThan(0);
    for (const citation of answer.citations) {
      expect(allowedIds.has(citation.documentId)).toBe(true);
      const stored = savedChunks().find((chunk) => chunk.id === citation.chunkId);
      expect(stored).toBeDefined();
      expect(stored!.documentId).toBe(citation.documentId);
      expect(stored!.text).toContain(citation.quote);
    }
    for (const sentence of answer.sentences) {
      for (const number of sentence.citations) {
        expect(answer.citations.some((citation) => citation.number === number)).toBe(true);
      }
    }
  });
});
