import { describe, expect, it, vi } from 'vitest';
import {
  ANSWER_SYSTEM_PROMPT,
  AnswerCancelledError,
  INSUFFICIENT_ANSWER_TEXT,
  MAX_ANSWER_SOURCES,
  MIN_GROUNDING_COVERAGE,
  buildAnswerPrompt,
  buildExtractiveAnswer,
  buildInsufficientAnswer,
  generateGroundedAnswer,
  isSentenceGroundedBySources,
  parseModelAnswer,
  selectAnswerEvidence,
  type AnswerGenerationRequest,
} from '@/lib/answer';
import { ANSWER_MAX_NEW_TOKENS } from '@/lib/answerConfig';
import type { SearchMatch } from '@/lib/search';
import type { DocumentFile, TextChunk } from '@/types';

function makeDocument(id: string, name: string): DocumentFile {
  return {
    id,
    workspaceId: 'w',
    name,
    kind: 'txt',
    size: 100,
    addedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeChunk(documentId: string, index: number, text: string, page = 1): TextChunk {
  return {
    id: `${documentId}:${index}`,
    documentId,
    documentName: `${documentId}.txt`,
    page,
    index,
    start: 0,
    end: text.length,
    text,
  };
}

function makeMatch(
  document: DocumentFile,
  chunk: TextChunk,
  extra: Partial<SearchMatch> = {},
): SearchMatch {
  return {
    chunk,
    document,
    score: 1,
    mode: 'keyword',
    semanticScore: null,
    keywordScore: 1,
    semanticRank: null,
    keywordRank: 1,
    rrfScore: null,
    ...extra,
  };
}

const docA = makeDocument('a', 'api-guide.txt');
const docB = makeDocument('b', 'billing.txt');
const docC = makeDocument('c', 'extra.txt');
const docD = makeDocument('d', 'unrelated.txt');

const chunkA = makeChunk(
  'a',
  0,
  'The API token limit is 100 requests per minute. Tokens reset each hour.\nAnother line about errors.',
);
const chunkB = makeChunk(
  'b',
  2,
  'Refunds take 5 business days. Contact support for billing questions.',
  3,
);
const chunkC = makeChunk('c', 0, 'Token limit details: each workspace can use 100 requests per minute.');
const chunkD = makeChunk('d', 0, 'Office hours are 9 to 5 on weekdays.');

describe('answer evidence selection', () => {
  it('keeps strong semantic matches and ignores weak keyword matches', () => {
    const semantic = makeMatch(docA, chunkA, {
      mode: 'semantic',
      keywordScore: null,
      semanticScore: 0.7,
      keywordRank: null,
      semanticRank: 2,
    });
    const weakKeyword = makeMatch(docD, chunkD, {
      keywordScore: 1,
      mode: 'keyword',
    });
    const evidence = selectAnswerEvidence('What is the API token limit?', [semantic, weakKeyword]);
    expect(evidence).toHaveLength(1);
    expect(evidence[0].match.chunk.id).toBe('a:0');
    expect(evidence[0].number).toBe(1);
    expect(evidence[0].quote.length).toBeGreaterThan(10);
    expect(chunkA.text).toContain(evidence[0].quote);
    expect(evidence[0].sourceText).toBe(chunkA.text);
  });

  it('requires enough keyword coverage and rejects matches without text', () => {
    const weakCoverage = makeMatch(docD, chunkD, {
      chunk: makeChunk('d', 0, 'Office hours are weekdays.'),
      keywordScore: 1,
    });
    expect(selectAnswerEvidence('What is the refund time?', [weakCoverage])).toEqual([]);

    const strong = makeMatch(docB, chunkB, { keywordScore: 2 });
    const evidence = selectAnswerEvidence('How long do refunds take?', [strong]);
    expect(evidence).toHaveLength(1);
    expect(evidence[0].quote).toContain('Refunds take 5 business days.');
    expect(chunkB.text).toContain(evidence[0].quote);

    const emptyChunk = makeChunk('e', 0, '   ');
    expect(
      selectAnswerEvidence('token limit', [makeMatch(makeDocument('e', 'e.txt'), emptyChunk)]),
    ).toEqual([]);
  });

  it('caps the source count and skips heading-only quotes when possible', () => {
    const headingChunk = makeChunk('h', 0, '# API token limit\nThe API token limit is 100 requests per minute.');
    const headingDoc = makeDocument('h', 'heading.txt');
    const matches = [docA, docB, docC, docD].map((doc) => {
      if (doc.id === 'a') return makeMatch(doc, chunkA);
      if (doc.id === 'c') return makeMatch(doc, chunkC);
      if (doc.id === 'd') return makeMatch(doc, chunkD);
      return makeMatch(doc, chunkB, { keywordScore: 1 });
    });
    const evidence = selectAnswerEvidence('What is the API token limit?', [
      makeMatch(headingDoc, headingChunk),
      ...matches,
    ], { maxSources: MAX_ANSWER_SOURCES });
    expect(evidence).toHaveLength(MAX_ANSWER_SOURCES);
    expect(evidence[0].quote).toContain('The API token limit is 100 requests per minute.');
    expect(evidence[0].quote.startsWith('#')).toBe(false);
    expect(evidence.map((source) => source.number)).toEqual([1, 2, 3]);
  });

  it('returns no evidence for a query with only stopwords', () => {
    expect(
      selectAnswerEvidence('the and of', [makeMatch(docA, chunkA)]),
    ).toEqual([]);
  });
});

describe('extractive answers and citations', () => {
  it('quotes exact sentences with numbered citations', () => {
    const answer = buildExtractiveAnswer('What is the API token limit?', [
      makeMatch(docA, chunkA, { score: 0.9 }),
      makeMatch(docC, chunkC, { score: 0.5, keywordRank: 2 }),
    ]);
    expect(answer.status).toBe('answered');
    expect(answer.method).toBe('extractive');
    expect(answer.question).toBe('What is the API token limit?');
    expect(answer.sourcesConsidered).toBe(2);
    expect(answer.sentences).toHaveLength(2);
    expect(answer.citations).toHaveLength(2);
    expect(answer.citations.map((citation) => citation.number)).toEqual([1, 2]);
    expect(answer.citations[0]).toMatchObject({
      id: 'a:0',
      chunkId: 'a:0',
      documentId: 'a',
      documentName: 'api-guide.txt',
      page: 1,
      chunkIndex: 0,
    });
    for (const citation of answer.citations) {
      const chunk = citation.chunkId === 'a:0' ? chunkA : chunkC;
      expect(chunk.text).toContain(citation.quote);
    }
    expect(answer.sentences[0].text).toBe(answer.citations[0].quote);
    expect(answer.sentences[0].citations).toEqual([1]);
    expect(answer.note).toBeNull();
  });

  it('returns a clear insufficient answer when no evidence exists', () => {
    const answer = buildExtractiveAnswer('How long do refunds take?', [
      makeMatch(docD, chunkD, { keywordScore: 0.2 }),
    ]);
    expect(answer).toMatchObject({
      status: 'insufficient',
      method: 'extractive',
      sentences: [],
      citations: [],
      sourcesConsidered: 1,
    });
    expect(answer.note).toContain('No retrieved chunk');
    expect(INSUFFICIENT_ANSWER_TEXT).toContain('not contain enough information');
    expect(
      buildInsufficientAnswer('q', 'local-model', 'NOT_ENOUGH_INFO', 2),
    ).toEqual({
      question: 'q',
      status: 'insufficient',
      method: 'local-model',
      sentences: [],
      citations: [],
      note: 'NOT_ENOUGH_INFO',
      sourcesConsidered: 2,
    });
  });
});

describe('grounded local model answers', () => {
  const evidence = selectAnswerEvidence('What is the API token limit?', [
    makeMatch(docA, chunkA),
    makeMatch(docC, chunkC, { keywordRank: 2 }),
  ]);

  it('builds a prompt with numbered sources and strict rules', () => {
    const messages = buildAnswerPrompt('What is the API token limit?', evidence);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toEqual({ role: 'system', content: ANSWER_SYSTEM_PROMPT });
    expect(messages[0].content).toContain('ONLY the numbered sources');
    expect(messages[0].content).toContain('[1]');
    expect(messages[1].role).toBe('user');
    expect(messages[1].content).toContain('[1] The API token limit is 100 requests per minute.');
    expect(messages[1].content).toContain('[2] Token limit details:');
    expect(messages[1].content).toContain('Question: What is the API token limit?');
    expect(messages[1].content).toContain('NOT_ENOUGH_INFO');
  });

  it('checks sentence grounding and required numbers', () => {
    expect(
      isSentenceGroundedBySources('The API token limit is 100 requests per minute.', [
        chunkA.text,
      ]),
    ).toBe(true);
    expect(isSentenceGroundedBySources('The limit is 500 requests.', [chunkA.text])).toBe(false);
    expect(isSentenceGroundedBySources('Unrelated words about weather.', [chunkA.text])).toBe(false);
    expect(isSentenceGroundedBySources('the and of', [chunkA.text])).toBe(false);
    expect(MIN_GROUNDING_COVERAGE).toBe(0.6);
  });

  it('parses a cited model answer and maps citations to verified chunks', () => {
    const result = parseModelAnswer(
      'What is the API token limit?',
      'Answer: The API token limit is 100 requests per minute [1]. Tokens reset each hour [1]. Workspaces share 100 requests per minute [2].',
      evidence,
      2,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected parsed answer');
    expect(result.answer).toMatchObject({
      status: 'answered',
      method: 'local-model',
      sourcesConsidered: 2,
      note: null,
    });
    expect(result.answer.sentences).toHaveLength(3);
    expect(result.answer.sentences[0].text).toBe('The API token limit is 100 requests per minute.');
    expect(result.answer.sentences[0].citations).toEqual([1]);
    expect(result.answer.sentences[1].citations).toEqual([1]);
    expect(result.answer.citations).toHaveLength(2);
    expect(result.answer.citations[0]).toMatchObject({
      number: 1,
      chunkId: 'a:0',
      documentId: 'a',
      quote: 'The API token limit is 100 requests per minute.',
    });
    expect(result.answer.citations[1].number).toBe(2);
    expect(new Set(result.answer.citations.map((citation) => citation.id)).size).toBe(2);
    for (const sentence of result.answer.sentences) {
      expect(sentence.citations.length).toBeGreaterThan(0);
    }
  });

  it('supports multiple citations, labels and bullet lists', () => {
    const result = parseModelAnswer(
      'What is the API token limit?',
      'Final answer:\n- The API token limit is 100 requests per minute [1, 2].\n- Ignore this sentence [3].',
      evidence,
      2,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected parsed answer');
    expect(result.answer.sentences).toHaveLength(1);
    expect(result.answer.sentences[0].citations).toEqual([1, 2]);
    expect(result.answer.citations).toHaveLength(2);
  });

  it('rejects answers without valid citations or supported facts', () => {
    expect(
      parseModelAnswer(
        'What is the API token limit?',
        'The API token limit is 100 requests per minute.',
        evidence,
        1,
      ),
    ).toMatchObject({ ok: false });

    expect(
      parseModelAnswer(
        'What is the API token limit?',
        'The API token limit is 100 requests per minute [9].',
        evidence,
        1,
      ),
    ).toMatchObject({ ok: false });

    expect(
      parseModelAnswer(
        'What is the API token limit?',
        'The API token limit is 500 requests per minute [1].',
        evidence,
        1,
      ),
    ).toMatchObject({ ok: false });

    expect(parseModelAnswer('What is the API token limit?', '   ', evidence, 1)).toEqual({
      ok: false,
      reason: 'The local model returned an empty answer.',
    });
  });

  it('handles NOT_ENOUGH_INFO and limits the sentence count', () => {
    const insufficient = parseModelAnswer(
      'What is the API token limit?',
      'NOT_ENOUGH_INFO',
      evidence,
      2,
    );
    expect(insufficient).toMatchObject({
      ok: true,
      answer: {
        status: 'insufficient',
        method: 'local-model',
        sentences: [],
        citations: [],
        sourcesConsidered: 2,
      },
    });

    const many = parseModelAnswer(
      'What is the API token limit?',
      Array.from(
        { length: 8 },
        () => 'The API token limit is 100 requests per minute [1].',
      ).join(' '),
      evidence,
      2,
    );
    expect(many.ok).toBe(true);
    if (many.ok) expect(many.answer.sentences.length).toBeLessThanOrEqual(4);
  });

  it('uses the extractive answer without a local model', async () => {
    const answer = await generateGroundedAnswer('What is the API token limit?', [
      makeMatch(docA, chunkA),
    ]);
    expect(answer.method).toBe('extractive');
    expect(answer.status).toBe('answered');
    expect(answer.note).toBeNull();
  });

  it('adds a note when the local model was requested but is unavailable', async () => {
    const answer = await generateGroundedAnswer(
      'What is the API token limit?',
      [makeMatch(docA, chunkA)],
      { useLocalModel: true },
    );
    expect(answer.method).toBe('extractive');
    expect(answer.note).toContain('not available');
  });

  it('generates a verified local model answer and passes options', async () => {
    const progress: string[] = [];
    const generator = vi.fn(async (request: AnswerGenerationRequest) => {
      expect(request.question).toBe('What is the API token limit?');
      expect(request.maxNewTokens).toBe(ANSWER_MAX_NEW_TOKENS);
      expect(request.messages[0].content).toBe(ANSWER_SYSTEM_PROMPT);
      return 'The API token limit is 100 requests per minute [1].';
    });
    const answer = await generateGroundedAnswer(
      'What is the API token limit?',
      [makeMatch(docA, chunkA), makeMatch(docC, chunkC, { keywordRank: 2 })],
      {
        useLocalModel: true,
        generator,
        onProgress: (event) => progress.push(event.stage),
      },
    );
    expect(generator).toHaveBeenCalledTimes(1);
    expect(answer.status).toBe('answered');
    expect(answer.method).toBe('local-model');
    expect(answer.note).toBeNull();
    expect(answer.sentences[0].citations).toEqual([1]);
    expect(progress).toContain('Preparing sources for the local model');
    expect(progress[progress.length - 1]).toBe('Answer checked against the documents');
  });

  it('falls back to quotes when model output cannot be verified', async () => {
    const answer = await generateGroundedAnswer(
      'What is the API token limit?',
      [makeMatch(docA, chunkA)],
      {
        useLocalModel: true,
        generator: async () => 'The API token limit is 500 requests per minute [1].',
      },
    );
    expect(answer.method).toBe('extractive');
    expect(answer.status).toBe('answered');
    expect(answer.note).toContain('could not be verified');
  });

  it('falls back to quotes when the local model fails', async () => {
    const answer = await generateGroundedAnswer(
      'What is the API token limit?',
      [makeMatch(docA, chunkA)],
      {
        useLocalModel: true,
        generator: async () => {
          throw new Error('worker stopped');
        },
      },
    );
    expect(answer.method).toBe('extractive');
    expect(answer.note).toContain('could not create an answer');
  });

  it('throws a cancel error when generation is aborted', async () => {
    const controller = new AbortController();
    await expect(
      generateGroundedAnswer('What is the API token limit?', [makeMatch(docA, chunkA)], {
        useLocalModel: true,
        signal: controller.signal,
        generator: async () => {
          controller.abort();
          return 'The API token limit is 100 requests per minute [1].';
        },
      }),
    ).rejects.toBeInstanceOf(AnswerCancelledError);

    const abortError = new Error('aborted');
    abortError.name = 'AbortError';
    await expect(
      generateGroundedAnswer('What is the API token limit?', [makeMatch(docA, chunkA)], {
        useLocalModel: true,
        generator: async () => {
          throw abortError;
        },
      }),
    ).rejects.toBeInstanceOf(AnswerCancelledError);
  });

  it('returns an insufficient answer when there is no evidence', async () => {
    const generator = vi.fn(async () => 'should not run');
    const answer = await generateGroundedAnswer('What is the refund time?', [
      makeMatch(docD, chunkD),
    ], { useLocalModel: true, generator });
    expect(answer.status).toBe('insufficient');
    expect(answer.method).toBe('extractive');
    expect(generator).not.toHaveBeenCalled();
  });
});
