import type { SearchMatch } from '@/lib/search';
import { queryTerms, tokenize } from '@/lib/bm25';
import {
  ANSWER_MAX_NEW_TOKENS,
  ANSWER_MAX_SOURCE_CHARS,
  type AnswerChatMessage,
} from '@/lib/answerConfig';

/** Maximum number of retrieved chunks used to make an answer. */
export const MAX_ANSWER_SOURCES = 3;
/** Maximum number of sentences in a generated answer. */
export const MAX_ANSWER_SENTENCES = 4;
/** Maximum length of one quoted sentence. */
export const MAX_QUOTE_LENGTH = 360;
/** A meaning match needs at least this cosine similarity to support an answer. */
export const MIN_ANSWER_SIMILARITY = 0.45;
/** A keyword match needs at least this share of the meaningful query words. */
export const MIN_KEYWORD_COVERAGE = 0.5;
/** A generated sentence needs this share of its content words in the cited text. */
export const MIN_GROUNDING_COVERAGE = 0.6;

export const INSUFFICIENT_ANSWER_TEXT =
  'The documents do not contain enough information to answer that question.';

/** The user cancelled local answer generation. */
export class AnswerCancelledError extends Error {
  constructor(message = 'Answer generation was cancelled.') {
    super(message);
    this.name = 'AnswerCancelledError';
  }
}

export type AnswerStatus = 'answered' | 'insufficient';
export type AnswerMethod = 'extractive' | 'local-model';

export interface AnswerCitation {
  id: string;
  /** Number shown in the answer, starting at 1. */
  number: number;
  chunkId: string;
  documentId: string;
  documentName: string;
  page: number;
  chunkIndex: number;
  /** Exact text from the document chunk that supports the answer. */
  quote: string;
}

export interface AnswerSentence {
  text: string;
  /** Citation numbers for this sentence. */
  citations: number[];
}

export interface GeneratedAnswer {
  question: string;
  status: AnswerStatus;
  method: AnswerMethod;
  sentences: AnswerSentence[];
  citations: AnswerCitation[];
  /** Extra note, for example a fallback reason or a refusal reason. */
  note: string | null;
  /** Number of retrieved matches considered before evidence checks. */
  sourcesConsidered: number;
}

export interface AnswerProgress {
  stage: string;
  percent: number;
}

export interface AnswerGenerationRequest {
  question: string;
  messages: AnswerChatMessage[];
  maxNewTokens: number;
  signal?: AbortSignal;
  onProgress?: (progress: AnswerProgress) => void;
}

/** Calls the local browser model and returns its raw text answer. */
export type AnswerGenerator = (request: AnswerGenerationRequest) => Promise<string>;

export interface AnswerEvidence {
  match: SearchMatch;
  /** Source number sent to the local model, starting at 1. */
  number: number;
  /** Best exact sentence from the chunk for the question. */
  quote: string;
  /** Chunk text sent to the model and used to verify generated sentences. */
  sourceText: string;
}

export interface SelectEvidenceOptions {
  maxSources?: number;
  minSimilarity?: number;
  keywordCoverage?: number;
}

export interface GenerateAnswerOptions extends SelectEvidenceOptions {
  useLocalModel?: boolean;
  generator?: AnswerGenerator;
  signal?: AbortSignal;
  onProgress?: (progress: AnswerProgress) => void;
  maxNewTokens?: number;
}

export interface SentenceSpan {
  text: string;
  start: number;
  end: number;
}

/** Split text into sentences and keep exact offsets into the original text. */
export function splitSentenceSpans(text: string): SentenceSpan[] {
  const spans: SentenceSpan[] = [];
  const pushSpan = (from: number, to: number) => {
    let start = from;
    let end = to;
    while (start < end && /\s/.test(text[start])) start += 1;
    while (end > start && /\s/.test(text[end - 1])) end -= 1;
    if (end > start) {
      spans.push({ text: text.slice(start, end), start, end });
    }
  };

  let cursor = 0;
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === '\n') {
      pushSpan(cursor, index);
      index += 1;
      while (index < text.length && text[index] === '\n') index += 1;
      cursor = index;
      continue;
    }
    if (char === '.' || char === '!' || char === '?') {
      let end = index + 1;
      while (
        end < text.length &&
        (text[end] === '.' ||
          text[end] === '!' ||
          text[end] === '?' ||
          text[end] === '"' ||
          text[end] === '”' ||
          text[end] === '’' ||
          text[end] === ')')
      ) {
        end += 1;
      }
      if (end >= text.length || /\s/.test(text[end])) {
        pushSpan(cursor, end);
        index = end;
        cursor = end;
        continue;
      }
    }
    index += 1;
  }
  if (cursor < text.length) pushSpan(cursor, text.length);
  return spans;
}

/** Cut text to a length limit at a word boundary. The result is an exact substring. */
export function truncateExact(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  let cut = text.slice(0, maxLength);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace > maxLength * 0.6) cut = cut.slice(0, lastSpace);
  return cut.trim();
}

export function isHeadingLike(text: string): boolean {
  return /^\s*#{1,6}\s/.test(text);
}

function countTermOverlap(tokens: Set<string>, terms: string[]): number {
  let overlap = 0;
  for (const term of terms) {
    if (tokens.has(term)) overlap += 1;
  }
  return overlap;
}

/** Pick the best exact sentence from a chunk for the question and optional extra text. */
function selectBestQuote(
  chunkText: string,
  questionTerms: string[],
  extraText?: string,
): string | null {
  const spans = splitSentenceSpans(chunkText);
  if (spans.length === 0) return null;
  const nonHeadings = spans.filter((span) => !isHeadingLike(span.text));
  const candidates = nonHeadings.length > 0 ? nonHeadings : spans;
  const extraTerms = extraText ? [...new Set(tokenize(extraText))] : [];

  let best = candidates[0];
  let bestScore = -1;
  for (const candidate of candidates) {
    const tokens = new Set(tokenize(candidate.text));
    const score =
      countTermOverlap(tokens, questionTerms) * 3 +
      countTermOverlap(tokens, extraTerms);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return truncateExact(best.text, MAX_QUOTE_LENGTH);
}

function matchHasEnoughEvidence(
  match: SearchMatch,
  terms: string[],
  minSimilarity: number,
  keywordCoverage: number,
): boolean {
  if (terms.length === 0) return false;
  const tokens = new Set(tokenize(match.chunk.text));
  const overlap = countTermOverlap(tokens, terms);
  const coverage = overlap / terms.length;
  if (match.semanticScore !== null && match.semanticScore >= minSimilarity) {
    return true;
  }
  if (match.keywordScore === null) return false;
  if (terms.length === 1) return overlap >= 1;
  return coverage >= keywordCoverage;
}

/**
 * Choose the retrieved chunks that can support an answer. Matches must already
 * be in relevance order. Low-evidence matches are left out so the answer can
 * clearly state when the documents do not contain enough information.
 */
export function selectAnswerEvidence(
  question: string,
  matches: SearchMatch[],
  options: SelectEvidenceOptions = {},
): AnswerEvidence[] {
  const terms = queryTerms(question);
  if (terms.length === 0) return [];
  const maxSources = Math.max(1, Math.trunc(options.maxSources ?? MAX_ANSWER_SOURCES));
  const minSimilarity = options.minSimilarity ?? MIN_ANSWER_SIMILARITY;
  const keywordCoverage = options.keywordCoverage ?? MIN_KEYWORD_COVERAGE;
  const evidence: AnswerEvidence[] = [];

  for (const match of matches) {
    if (evidence.length >= maxSources) break;
    if (!matchHasEnoughEvidence(match, terms, minSimilarity, keywordCoverage)) continue;
    const sourceText = truncateExact(match.chunk.text.trim(), ANSWER_MAX_SOURCE_CHARS);
    if (!sourceText) continue;
    const quote = selectBestQuote(match.chunk.text, terms);
    if (!quote) continue;
    evidence.push({
      match,
      number: evidence.length + 1,
      quote,
      sourceText,
    });
  }
  return evidence;
}

export function buildInsufficientAnswer(
  question: string,
  method: AnswerMethod,
  note: string | null,
  sourcesConsidered: number,
): GeneratedAnswer {
  return {
    question,
    status: 'insufficient',
    method,
    sentences: [],
    citations: [],
    note,
    sourcesConsidered,
  };
}

function buildExtractiveFromEvidence(
  question: string,
  evidence: AnswerEvidence[],
  sourcesConsidered: number,
): GeneratedAnswer {
  const citations: AnswerCitation[] = evidence.map((source, index) => ({
    id: source.match.chunk.id,
    number: index + 1,
    chunkId: source.match.chunk.id,
    documentId: source.match.document.id,
    documentName: source.match.document.name,
    page: source.match.chunk.page,
    chunkIndex: source.match.chunk.index,
    quote: source.quote,
  }));
  const sentences: AnswerSentence[] = evidence.map((source, index) => ({
    text: source.quote,
    citations: [index + 1],
  }));
  return {
    question,
    status: 'answered',
    method: 'extractive',
    sentences,
    citations,
    note: null,
    sourcesConsidered,
  };
}

/**
 * Extractive answer: quote the best sentence from the most relevant chunks.
 * Every citation is an exact substring of its saved chunk.
 */
export function buildExtractiveAnswer(
  question: string,
  matches: SearchMatch[],
  options: SelectEvidenceOptions = {},
): GeneratedAnswer {
  const evidence = selectAnswerEvidence(question, matches, options);
  if (evidence.length === 0) {
    return buildInsufficientAnswer(
      question,
      'extractive',
      'No retrieved chunk has enough keyword or meaning overlap with the question.',
      matches.length,
    );
  }
  return buildExtractiveFromEvidence(question, evidence, matches.length);
}

export const ANSWER_SYSTEM_PROMPT = [
  'You are a careful question-answering assistant for LocalRAG.',
  'Answer the question using ONLY the numbered sources provided by the user.',
  'Rules:',
  '- Use only facts that appear in the sources. Do not use outside knowledge.',
  '- Put a citation after every sentence, like this: The limit is 100 requests per minute [1].',
  '- Use only source numbers from the provided list.',
  '- If the sources do not contain enough information to answer, reply only with NOT_ENOUGH_INFO.',
  '- Keep the answer short: at most 3 sentences.',
  '- Do not invent numbers, names or facts.',
].join('\n');

/** Build the chat messages for the local model from verified evidence sources. */
export function buildAnswerPrompt(
  question: string,
  evidence: AnswerEvidence[],
): AnswerChatMessage[] {
  const sources = evidence
    .map((source) => `[${source.number}] ${source.sourceText}`)
    .join('\n\n');
  const user = [
    'Sources:',
    sources,
    '',
    `Question: ${question.trim()}`,
    '',
    'Answer using only the sources above. Cite each sentence with [number]. If the sources do not contain the answer, reply NOT_ENOUGH_INFO.',
  ].join('\n');
  return [
    { role: 'system', content: ANSWER_SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

/** Check that a generated sentence is supported by the cited source text. */
export function isSentenceGroundedBySources(
  sentenceText: string,
  sourceTexts: string[],
): boolean {
  const sentenceTerms = [...new Set(tokenize(sentenceText))];
  if (sentenceTerms.length === 0) return false;
  const sourceTokens = new Set<string>();
  for (const sourceText of sourceTexts) {
    for (const token of tokenize(sourceText)) sourceTokens.add(token);
  }
  const covered = sentenceTerms.filter((term) => sourceTokens.has(term)).length;
  if (covered === 0) return false;
  if (covered / sentenceTerms.length < MIN_GROUNDING_COVERAGE) return false;

  // Every number in the generated sentence must also appear in a cited source.
  const numbers = sentenceText.match(/\d+(?:[.,]\d+)?/g) ?? [];
  for (const number of numbers) {
    if (!sourceTexts.some((text) => text.includes(number))) return false;
  }
  return true;
}

export function splitModelAnswerText(raw: string): string[] {
  const result: string[] = [];
  for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
    const withoutBullet = line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim();
    if (!withoutBullet) continue;
    const withoutLabel = withoutBullet.replace(/^(?:answer|final answer)\s*:\s*/i, '').trim();
    if (!withoutLabel) continue;
    const pieces = withoutLabel.split(/(?<=[.!?])\s+(?=\S)/);
    for (const piece of pieces) {
      const trimmed = piece.trim();
      if (trimmed) result.push(trimmed);
    }
  }
  return result;
}

export type ParseModelAnswerOutcome =
  | { ok: true; answer: GeneratedAnswer }
  | { ok: false; reason: string };

/**
 * Parse and check a local model answer. A sentence is kept only when it has at
 * least one valid citation and is supported by the cited source text. The
 * result is rejected (and the extractive answer used) when nothing can be
 * verified.
 */
export function parseModelAnswer(
  question: string,
  rawOutput: string,
  evidence: AnswerEvidence[],
  sourcesConsidered: number,
): ParseModelAnswerOutcome {
  const cleaned = rawOutput.replace(/^\s*(?:answer|final answer)\s*:\s*/i, '').trim();
  if (!cleaned) {
    return { ok: false, reason: 'The local model returned an empty answer.' };
  }
  if (/\bNOT_ENOUGH_INFO\b/i.test(cleaned)) {
    return {
      ok: true,
      answer: buildInsufficientAnswer(
        question,
        'local-model',
        'The local model reported that the retrieved text does not contain the answer.',
        sourcesConsidered,
      ),
    };
  }

  const questionTerms = queryTerms(question);
  const verified: { text: string; sourceNumbers: number[] }[] = [];

  for (const part of splitModelAnswerText(cleaned)) {
    if (verified.length >= MAX_ANSWER_SENTENCES) break;
    const sourceNumbers: number[] = [];
    const sentenceText = part
      .replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (_full, group: string) => {
        for (const piece of group.split(',')) {
          const number = Number(piece.trim());
          if (Number.isInteger(number)) sourceNumbers.push(number);
        }
        return ' ';
      })
      .replace(/\s+/g, ' ')
      .replace(/\s+([.,!?;:])/g, '$1')
      .trim();

    const uniqueNumbers = [...new Set(sourceNumbers)];
    if (!sentenceText || uniqueNumbers.length === 0) continue;
    if (uniqueNumbers.some((number) => number < 1 || number > evidence.length)) continue;

    const citedSourceTexts = uniqueNumbers.map((number) => evidence[number - 1].sourceText);
    if (!isSentenceGroundedBySources(sentenceText, citedSourceTexts)) continue;
    verified.push({ text: sentenceText, sourceNumbers: uniqueNumbers });
  }

  if (verified.length === 0) {
    return {
      ok: false,
      reason: 'No sentence in the local model answer could be verified against the cited document text.',
    };
  }

  const citationBySource = new Map<number, AnswerCitation>();
  const citations: AnswerCitation[] = [];
  const sentences: AnswerSentence[] = [];

  for (const item of verified) {
    const numbers: number[] = [];
    for (const sourceNumber of item.sourceNumbers) {
      let citation = citationBySource.get(sourceNumber);
      if (!citation) {
        const source = evidence[sourceNumber - 1];
        const quote =
          selectBestQuote(source.match.chunk.text, questionTerms, item.text) ?? source.quote;
        citation = {
          id: `${source.match.chunk.id}:${citations.length + 1}`,
          number: citations.length + 1,
          chunkId: source.match.chunk.id,
          documentId: source.match.document.id,
          documentName: source.match.document.name,
          page: source.match.chunk.page,
          chunkIndex: source.match.chunk.index,
          quote,
        };
        citationBySource.set(sourceNumber, citation);
        citations.push(citation);
      }
      numbers.push(citation.number);
    }
    sentences.push({ text: item.text, citations: [...new Set(numbers)] });
  }

  return {
    ok: true,
    answer: {
      question,
      status: 'answered',
      method: 'local-model',
      sentences,
      citations,
      note: null,
      sourcesConsidered,
    },
  };
}

/**
 * Build an answer from the most relevant hybrid search matches. The extractive
 * answer always works. When a local generator is requested, its output is
 * verified against the cited chunks; on any failure the extractive answer is
 * returned with a note.
 */
export async function generateGroundedAnswer(
  question: string,
  matches: SearchMatch[],
  options: GenerateAnswerOptions = {},
): Promise<GeneratedAnswer> {
  const evidence = selectAnswerEvidence(question, matches, options);
  if (evidence.length === 0) {
    return buildInsufficientAnswer(
      question,
      'extractive',
      'No retrieved chunk has enough keyword or meaning overlap with the question.',
      matches.length,
    );
  }

  const extractive = buildExtractiveFromEvidence(question, evidence, matches.length);
  if (!options.useLocalModel) return extractive;

  if (!options.generator) {
    return {
      ...extractive,
      note: 'The local answer model is not available in this browser, so this answer is quoted directly from the documents.',
    };
  }

  try {
    options.onProgress?.({ stage: 'Preparing sources for the local model', percent: 5 });
    const raw = await options.generator({
      question: question.trim(),
      messages: buildAnswerPrompt(question, evidence),
      maxNewTokens: options.maxNewTokens ?? ANSWER_MAX_NEW_TOKENS,
      signal: options.signal,
      onProgress: options.onProgress,
    });
    if (options.signal?.aborted) {
      throw new AnswerCancelledError();
    }
    const parsed = parseModelAnswer(question, raw, evidence, matches.length);
    if (parsed.ok) {
      if (parsed.answer.status === 'answered') {
        options.onProgress?.({ stage: 'Answer checked against the documents', percent: 100 });
      }
      return parsed.answer;
    }
    options.onProgress?.({ stage: 'Local answer could not be verified', percent: 100 });
    return {
      ...extractive,
      note: 'The local model answer could not be verified against the cited documents, so this answer is quoted directly from the documents instead.',
    };
  } catch (error) {
    if (
      error instanceof AnswerCancelledError ||
      (error instanceof Error && error.name === 'AbortError') ||
      options.signal?.aborted
    ) {
      throw error instanceof AnswerCancelledError
        ? error
        : new AnswerCancelledError();
    }
    options.onProgress?.({ stage: 'Local model unavailable', percent: 100 });
    return {
      ...extractive,
      note: 'The local model could not create an answer, so this answer is quoted directly from the documents.',
    };
  }
}
