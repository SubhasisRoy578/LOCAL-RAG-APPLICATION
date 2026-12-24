import type { ChunkEmbedding, DocumentFile, TextChunk } from '@/types';
import { tokenize } from '@/lib/bm25';
import { cosineSimilarity } from '@/lib/search';
import {
  AnswerCancelledError,
  MAX_QUOTE_LENGTH,
  isHeadingLike,
  isSentenceGroundedBySources,
  splitModelAnswerText,
  splitSentenceSpans,
  truncateExact,
  type AnswerGenerator,
  type AnswerProgress,
} from '@/lib/answer';
import {
  ANSWER_MAX_NEW_TOKENS,
  ANSWER_MAX_SOURCE_CHARS,
  type AnswerChatMessage,
} from '@/lib/answerConfig';

/** A citation points to an exact quote inside one saved chunk. */
export interface InsightCitation {
  chunkId: string;
  documentId: string;
  documentName: string;
  page: number;
  chunkIndex: number;
  /** Exact substring of the cited chunk text. */
  quote: string;
}

/** One sentence with a single exact source citation. */
export interface CitedSentence {
  text: string;
  citation: InsightCitation;
}

/** One sentence in a document summary. A local model sentence can cite several sources. */
export interface SummarySentence {
  text: string;
  citations: InsightCitation[];
}

export type SummaryMethod = 'extractive' | 'local-model';

export interface DocumentSummary {
  documentId: string;
  documentName: string;
  method: SummaryMethod;
  sentences: SummarySentence[];
  note: string | null;
  /** Number of saved chunks used as possible sources. */
  sourceCount: number;
}

export interface TopicItem {
  /** Term shown to the user. */
  term: string;
  /** Normalized search key used to match terms between documents. */
  stem: string;
  count: number;
  score: number;
  citation: InsightCitation;
}

export interface KeyFact {
  text: string;
  reason: string;
  citation: InsightCitation;
}

export interface DocumentInsights {
  summary: DocumentSummary;
  keywords: TopicItem[];
  topics: TopicItem[];
  keyFacts: KeyFact[];
  sentenceCount: number;
  chunkCount: number;
}

export interface InsightOptions {
  maxSummary?: number;
  maxKeywords?: number;
  maxTopics?: number;
  maxKeyFacts?: number;
}

export const MAX_SUMMARY_SENTENCES = 4;
export const MAX_LOCAL_SUMMARY_SENTENCES = 3;
export const MAX_KEYWORDS = 10;
export const MAX_TOPICS = 8;
export const MAX_KEY_FACTS = 5;
export const COMPARISON_SIMILARITY_THRESHOLD = 0.5;
export const COMPARISON_MEANING_THRESHOLD = 0.55;
export const COMPARISON_DIFFERENCE_TEXT_THRESHOLD = 0.45;

export interface SummarySource {
  number: number;
  chunk: TextChunk;
  document: DocumentFile;
  sourceText: string;
  quote: string;
}

export interface CompareDocumentsOptions {
  embeddingsA?: ChunkEmbedding[];
  embeddingsB?: ChunkEmbedding[];
  maxMatches?: number;
  maxUnique?: number;
}

export interface ComparisonMatch {
  left: InsightCitation;
  right: InsightCitation;
  /** Cosine similarity of shared words (0 to 1). */
  textScore: number;
  /** Cosine similarity of saved chunk embeddings, or null when unavailable. */
  meaningScore: number | null;
  /** Rank score used to order matched passages. */
  score: number;
}

export interface ComparisonValueDifference {
  left: InsightCitation;
  right: InsightCitation;
  leftValues: string[];
  rightValues: string[];
  textScore: number;
}

export interface SharedTopic {
  term: string;
  stem: string;
  left: TopicItem;
  right: TopicItem;
}

export interface DocumentComparison {
  documentA: { id: string; name: string };
  documentB: { id: string; name: string };
  /** Similarity of the full word lists of both documents (0 to 1). */
  lexicalSimilarity: number;
  /** Best saved chunk embedding similarity, or null when embeddings are not available. */
  embeddingSimilarity: number | null;
  sharedTopics: SharedTopic[];
  onlyInA: TopicItem[];
  onlyInB: TopicItem[];
  similarities: ComparisonMatch[];
  valueDifferences: ComparisonValueDifference[];
  onlyInAKeyPoints: CitedSentence[];
  onlyInBKeyPoints: CitedSentence[];
  sentenceCountA: number;
  sentenceCountB: number;
  note: string | null;
}

export interface SummarizeOptions extends InsightOptions {
  useLocalModel?: boolean;
  generator?: AnswerGenerator;
  signal?: AbortSignal;
  onProgress?: (progress: AnswerProgress) => void;
  maxNewTokens?: number;
  maxSources?: number;
}

interface SourceSentence {
  /** Exact trimmed sentence text from the saved chunk. */
  text: string;
  /** Exact quote (a shortened sentence when it is very long). */
  quote: string;
  chunk: TextChunk;
  document: DocumentFile;
  order: number;
  tokens: string[];
  tokenSet: Set<string>;
  tokenCounts: Map<string, number>;
}

interface TermInfo {
  stem: string;
  display: string;
  count: number;
  score: number;
}

interface PhraseInfo {
  key: string;
  display: string;
  count: number;
  score: number;
  stems: string[];
}

const NUMBER_PATTERN = /\d+(?:[.,]\d+)?/g;
const REQUIREMENT_PATTERN =
  /\b(?:must|shall|required?|should|need(?:s|ed)?|prohibit(?:s|ed)?|not allowed|only|policy|limit(?:s|ed)?|deadline|due|guarantee(?:s|d)?|warrant(?:y|ies))\b/i;
const DESCRIPTION_PATTERN =
  /\b(?:is|are|means|refers to|includes?|provides?|supports?|allows?|uses?)\b/i;

const KEY_SIGNALS: { reason: string; weight: number; test: (text: string) => boolean }[] = [
  { reason: 'Contains a number or date', weight: 2, test: (text) => /\d/.test(text) },
  { reason: 'Rule or requirement', weight: 1.6, test: (text) => REQUIREMENT_PATTERN.test(text) },
  { reason: 'Definition or description', weight: 1.1, test: (text) => DESCRIPTION_PATTERN.test(text) },
];

export const SUMMARY_SYSTEM_PROMPT = [
  'You are a careful summarization assistant for LocalRAG.',
  'Write a short summary using ONLY the numbered sources provided by the user.',
  'Rules:',
  '- Use only facts that appear in the sources. Do not use outside knowledge, opinions or guesses.',
  '- Put a citation after every sentence, like this: The limit is 100 requests per minute [1].',
  '- Use only source numbers from the provided list.',
  '- If the sources do not contain enough information to summarize, reply only with NOT_ENOUGH_INFO.',
  '- Keep the summary short: at most 3 sentences.',
  '- Do not invent numbers, names or facts.',
].join('\n');

function countTokens(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}

function contentWords(text: string): { raw: string; stem: string }[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const result: { raw: string; stem: string }[] = [];
  for (const raw of words) {
    const stems = tokenize(raw);
    if (stems.length === 0) continue;
    result.push({ raw, stem: stems[0] });
  }
  return result;
}

function normalizeKey(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function extractNumbers(text: string): string[] {
  return [...new Set(text.match(NUMBER_PATTERN) ?? [])];
}

function citationForSentence(sentence: SourceSentence, quote = sentence.quote): InsightCitation {
  return {
    chunkId: sentence.chunk.id,
    documentId: sentence.document.id,
    documentName: sentence.document.name,
    page: sentence.chunk.page,
    chunkIndex: sentence.chunk.index,
    quote,
  };
}

function sortedChunks(chunks: TextChunk[]): TextChunk[] {
  return [...chunks].sort((a, b) => a.index - b.index || a.start - b.start);
}

function collectSentences(document: DocumentFile, chunks: TextChunk[]): SourceSentence[] {
  const sentences: SourceSentence[] = [];
  const seen = new Set<string>();
  let order = 0;
  for (const chunk of sortedChunks(chunks)) {
    for (const span of splitSentenceSpans(chunk.text)) {
      const text = span.text.trim();
      if (!text || isHeadingLike(text)) continue;
      const tokens = tokenize(text);
      if (tokens.length < 2) continue;
      const key = normalizeKey(text);
      if (seen.has(key)) continue;
      const quote = truncateExact(text, MAX_QUOTE_LENGTH);
      if (!quote) continue;
      seen.add(key);
      sentences.push({
        text,
        quote,
        chunk,
        document,
        order,
        tokens,
        tokenSet: new Set(tokens),
        tokenCounts: countTokens(tokens),
      });
      order += 1;
    }
  }
  return sentences;
}

function termStatistics(sentences: SourceSentence[], chunks: TextChunk[]): Map<string, TermInfo> {
  const counts = new Map<string, number>();
  const displays = new Map<string, Map<string, number>>();
  for (const sentence of sentences) {
    for (const { raw, stem } of contentWords(sentence.text)) {
      counts.set(stem, (counts.get(stem) ?? 0) + 1);
      let displayCounts = displays.get(stem);
      if (!displayCounts) {
        displayCounts = new Map<string, number>();
        displays.set(stem, displayCounts);
      }
      displayCounts.set(raw, (displayCounts.get(raw) ?? 0) + 1);
    }
  }

  const chunkTerms: Set<string>[] = [];
  for (const chunk of chunks) {
    const terms = new Set(tokenize(chunk.text));
    if (terms.size > 0) chunkTerms.push(terms);
  }
  const chunkCount = Math.max(1, chunkTerms.length);
  const stats = new Map<string, TermInfo>();
  for (const [stem, count] of counts) {
    let df = 0;
    for (const terms of chunkTerms) if (terms.has(stem)) df += 1;
    const idf = Math.log(1 + chunkCount / (1 + Math.max(1, df)));
    let display = stem;
    let bestDisplayCount = -1;
    for (const [raw, rawCount] of displays.get(stem) ?? []) {
      if (rawCount > bestDisplayCount) {
        display = raw;
        bestDisplayCount = rawCount;
      }
    }
    stats.set(stem, { stem, display, count, score: (1 + Math.log(count)) * idf });
  }
  return stats;
}

function phraseStatistics(sentences: SourceSentence[], terms: Map<string, TermInfo>): PhraseInfo[] {
  const counts = new Map<string, number>();
  const displays = new Map<string, Map<string, number>>();
  for (const sentence of sentences) {
    const words = contentWords(sentence.text);
    for (let index = 0; index < words.length - 1; index += 1) {
      const first = words[index];
      const second = words[index + 1];
      const key = `${first.stem} ${second.stem}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      const display = `${first.raw} ${second.raw}`;
      let displayCounts = displays.get(key);
      if (!displayCounts) {
        displayCounts = new Map<string, number>();
        displays.set(key, displayCounts);
      }
      displayCounts.set(display, (displayCounts.get(display) ?? 0) + 1);
    }
  }

  const phrases: PhraseInfo[] = [];
  for (const [key, count] of counts) {
    if (count < 2) continue;
    const stems = key.split(' ');
    let display = key;
    let bestDisplayCount = -1;
    for (const [raw, rawCount] of displays.get(key) ?? []) {
      if (rawCount > bestDisplayCount) {
        display = raw;
        bestDisplayCount = rawCount;
      }
    }
    const termScore = stems.reduce((sum, stem) => sum + (terms.get(stem)?.score ?? 0), 0);
    phrases.push({
      key,
      display,
      count,
      score: count * 1.5 + termScore * 0.25,
      stems,
    });
  }
  phrases.sort((a, b) => b.count - a.count || b.score - a.score || a.key.localeCompare(b.key));
  return phrases;
}

function findBestSentence(
  sentences: SourceSentence[],
  stems: string[],
): SourceSentence | null {
  let best: SourceSentence | null = null;
  let bestScore = -1;
  for (const sentence of sentences) {
    if (!stems.every((stem) => sentence.tokenSet.has(stem))) continue;
    let occurrences = 0;
    for (const token of sentence.tokens) {
      if (stems.includes(token)) occurrences += 1;
    }
    const score = occurrences * 10 + Math.min(sentence.tokens.length, 40) * 0.01;
    if (score > bestScore) {
      best = sentence;
      bestScore = score;
    }
  }
  return best;
}

function buildKeywords(
  sentences: SourceSentence[],
  terms: Map<string, TermInfo>,
  maxKeywords: number,
): TopicItem[] {
  const sorted = [...terms.values()].sort(
    (a, b) => b.score - a.score || b.count - a.count || a.stem.localeCompare(b.stem),
  );
  const items: TopicItem[] = [];
  for (const term of sorted) {
    if (items.length >= maxKeywords) break;
    const sentence = findBestSentence(sentences, [term.stem]);
    if (!sentence) continue;
    items.push({
      term: term.display,
      stem: term.stem,
      count: term.count,
      score: term.score,
      citation: citationForSentence(sentence),
    });
  }
  return items;
}

function buildTopics(
  sentences: SourceSentence[],
  terms: Map<string, TermInfo>,
  maxTopics: number,
  fallback: TopicItem[],
): TopicItem[] {
  const phrases = phraseStatistics(sentences, terms);
  const items: TopicItem[] = [];
  for (const phrase of phrases) {
    if (items.length >= maxTopics) break;
    const sentence = findBestSentence(sentences, phrase.stems);
    if (!sentence) continue;
    items.push({
      term: phrase.display,
      stem: phrase.key,
      count: phrase.count,
      score: phrase.score,
      citation: citationForSentence(sentence),
    });
  }
  if (items.length === 0) {
    return fallback.slice(0, maxTopics).map((item) => ({ ...item }));
  }
  return items;
}

function sentenceImportance(
  sentence: SourceSentence,
  terms: Map<string, TermInfo>,
): number {
  const unique = new Set(sentence.tokens);
  let weight = 0;
  for (const token of unique) weight += terms.get(token)?.score ?? 0;
  const normalized = weight / Math.sqrt(Math.max(4, sentence.tokens.length));
  const positionBoost = sentence.order === 0 ? 1.2 : sentence.order < 3 ? 0.6 : 0;
  let signalBoost = 0;
  if (/\d/.test(sentence.text)) signalBoost += 0.4;
  if (REQUIREMENT_PATTERN.test(sentence.text)) signalBoost += 0.3;
  const lengthFactor =
    sentence.text.length < 30 ? 0.4 : sentence.text.length > 500 ? 0.8 : 1;
  return (normalized + positionBoost + signalBoost) * lengthFactor;
}

function isNearDuplicate(sentence: SourceSentence, selected: SourceSentence[]): boolean {
  for (const other of selected) {
    let shared = 0;
    for (const token of sentence.tokenSet) if (other.tokenSet.has(token)) shared += 1;
    const union = sentence.tokenSet.size + other.tokenSet.size - shared;
    if (union > 0 && shared / union >= 0.8) return true;
  }
  return false;
}

function buildExtractiveSummary(
  document: DocumentFile,
  sentences: SourceSentence[],
  terms: Map<string, TermInfo>,
  maxSentences: number,
  sourceCount: number,
): DocumentSummary {
  const selected: SourceSentence[] = [];
  const ranked = [...sentences].sort(
    (a, b) =>
      sentenceImportance(b, terms) - sentenceImportance(a, terms) || a.order - b.order,
  );
  for (const sentence of ranked) {
    if (selected.length >= maxSentences) break;
    if (isNearDuplicate(sentence, selected)) continue;
    selected.push(sentence);
  }
  selected.sort((a, b) => a.order - b.order);
  return {
    documentId: document.id,
    documentName: document.name,
    method: 'extractive',
    sentences: selected.map((sentence) => ({
      text: sentence.quote,
      citations: [citationForSentence(sentence)],
    })),
    note:
      sentences.length === 0
        ? 'No saved text chunks were found for this document. Process the document first.'
        : null,
    sourceCount,
  };
}

function buildKeyFacts(
  sentences: SourceSentence[],
  terms: Map<string, TermInfo>,
  maxFacts: number,
): KeyFact[] {
  const scored = sentences
    .filter((sentence) => sentence.text.length >= 20 && sentence.tokens.length >= 3)
    .map((sentence) => {
      const signal = KEY_SIGNALS.find((item) => item.test(sentence.text));
      return {
        sentence,
        reason: signal?.reason ?? 'Main point',
        score: sentenceImportance(sentence, terms) + (signal?.weight ?? 0),
      };
    })
    .sort((a, b) => b.score - a.score || a.sentence.order - b.sentence.order);

  const chosen: typeof scored = [];
  for (const item of scored) {
    if (chosen.length >= maxFacts) break;
    if (item.reason !== 'Main point') chosen.push(item);
  }
  for (const item of scored) {
    if (chosen.length >= maxFacts) break;
    if (!chosen.includes(item)) chosen.push(item);
  }
  chosen.sort((a, b) => a.sentence.order - b.sentence.order);
  return chosen.map((item) => ({
    text: item.sentence.quote,
    reason: item.reason,
    citation: citationForSentence(item.sentence),
  }));
}

interface PreparedDocument {
  chunks: TextChunk[];
  sentences: SourceSentence[];
  terms: Map<string, TermInfo>;
}

function prepareDocument(document: DocumentFile, chunks: TextChunk[]): PreparedDocument {
  const orderedChunks = sortedChunks(chunks);
  const sentences = collectSentences(document, orderedChunks);
  const terms = termStatistics(sentences, orderedChunks);
  return { chunks: orderedChunks, sentences, terms };
}

/** Extract an extractive summary, topics, keywords and key facts from saved chunks. */
export function extractDocumentInsights(
  document: DocumentFile,
  chunks: TextChunk[],
  options: InsightOptions = {},
): DocumentInsights {
  const prepared = prepareDocument(document, chunks);
  const maxSummary = Math.max(1, Math.trunc(options.maxSummary ?? MAX_SUMMARY_SENTENCES));
  const maxKeywords = Math.max(0, Math.trunc(options.maxKeywords ?? MAX_KEYWORDS));
  const maxTopics = Math.max(0, Math.trunc(options.maxTopics ?? MAX_TOPICS));
  const maxKeyFacts = Math.max(0, Math.trunc(options.maxKeyFacts ?? MAX_KEY_FACTS));

  if (prepared.sentences.length === 0) {
    return {
      summary: buildExtractiveSummary(
        document,
        [],
        prepared.terms,
        maxSummary,
        prepared.chunks.length,
      ),
      keywords: [],
      topics: [],
      keyFacts: [],
      sentenceCount: 0,
      chunkCount: prepared.chunks.length,
    };
  }

  const keywords = buildKeywords(prepared.sentences, prepared.terms, maxKeywords);
  const topics = buildTopics(prepared.sentences, prepared.terms, maxTopics, keywords);
  const keyFacts = buildKeyFacts(prepared.sentences, prepared.terms, maxKeyFacts);
  const summary = buildExtractiveSummary(
    document,
    prepared.sentences,
    prepared.terms,
    maxSummary,
    prepared.chunks.length,
  );
  return {
    summary,
    keywords,
    topics,
    keyFacts,
    sentenceCount: prepared.sentences.length,
    chunkCount: prepared.chunks.length,
  };
}

function bestQuoteForText(chunkText: string, sentenceText: string): string {
  const target = new Set(tokenize(sentenceText));
  const spans = splitSentenceSpans(chunkText)
    .map((span) => span.text.trim())
    .filter((text) => text.length > 0 && !isHeadingLike(text));
  const fallback = truncateExact(chunkText.trim(), MAX_QUOTE_LENGTH);
  if (spans.length === 0) return fallback;
  let best = spans[0];
  let bestScore = -1;
  for (const span of spans) {
    const tokens = new Set(tokenize(span));
    let shared = 0;
    for (const token of target) if (tokens.has(token)) shared += 1;
    const score = shared - Math.abs(tokens.size - target.size) * 0.01;
    if (score > bestScore) {
      best = span;
      bestScore = score;
    }
  }
  return truncateExact(best, MAX_QUOTE_LENGTH) || fallback;
}

function buildSummarySources(
  prepared: PreparedDocument,
  document: DocumentFile,
  maxSources: number,
): SummarySource[] {
  const selectedChunks: TextChunk[] = [];
  const rankedSentences = [...prepared.sentences].sort(
    (a, b) =>
      sentenceImportance(b, prepared.terms) - sentenceImportance(a, prepared.terms),
  );
  for (const sentence of rankedSentences) {
    if (selectedChunks.length >= maxSources) break;
    if (!selectedChunks.some((chunk) => chunk.id === sentence.chunk.id)) {
      selectedChunks.push(sentence.chunk);
    }
  }
  for (const chunk of prepared.chunks) {
    if (selectedChunks.length >= maxSources) break;
    if (!selectedChunks.some((item) => item.id === chunk.id)) selectedChunks.push(chunk);
  }
  return selectedChunks.map((chunk, index) => {
    const sourceText = truncateExact(chunk.text.trim(), ANSWER_MAX_SOURCE_CHARS);
    const span = splitSentenceSpans(chunk.text)
      .map((item) => item.text.trim())
      .find((text) => text.length > 0 && !isHeadingLike(text));
    const quote = span ? truncateExact(span, MAX_QUOTE_LENGTH) : sourceText;
    return {
      number: index + 1,
      chunk,
      document,
      sourceText,
      quote,
    };
  });
}

/** Build the local model prompt for a document summary from numbered chunks. */
export function buildSummaryPrompt(
  documentName: string,
  sources: SummarySource[],
): AnswerChatMessage[] {
  const text = sources
    .map((source) => `[${source.number}] ${source.sourceText}`)
    .join('\n\n');
  const user = [
    'Sources:',
    text,
    '',
    `Document: ${documentName.trim()}`,
    '',
    'Write a short summary using only the sources above. Cite every sentence with [number]. If the sources do not contain enough information, reply NOT_ENOUGH_INFO.',
  ].join('\n');
  return [
    { role: 'system', content: SUMMARY_SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

interface ParsedModelSummary {
  ok: boolean;
  sentences: { text: string; citations: InsightCitation[] }[];
  dropped: number;
}

function parseModelSummary(
  rawOutput: string,
  sources: SummarySource[],
  maxSentences: number,
): ParsedModelSummary {
  const cleaned = rawOutput.replace(/^\s*(?:summary|answer|final answer)\s*:\s*/i, '').trim();
  if (!cleaned || /\bNOT_ENOUGH_INFO\b/i.test(cleaned)) {
    return { ok: false, sentences: [], dropped: 0 };
  }
  const parts = splitModelAnswerText(cleaned);
  const sentences: { text: string; citations: InsightCitation[] }[] = [];
  let dropped = 0;

  for (const part of parts) {
    if (sentences.length >= maxSentences) break;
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
    if (
      !sentenceText ||
      uniqueNumbers.length === 0 ||
      uniqueNumbers.some((number) => number < 1 || number > sources.length)
    ) {
      dropped += 1;
      continue;
    }
    const cited = uniqueNumbers.map((number) => sources[number - 1]);
    if (
      !isSentenceGroundedBySources(
        sentenceText,
        cited.map((source) => source.sourceText),
      )
    ) {
      dropped += 1;
      continue;
    }
    const citations: InsightCitation[] = cited.map((source) => ({
      chunkId: source.chunk.id,
      documentId: source.document.id,
      documentName: source.document.name,
      page: source.chunk.page,
      chunkIndex: source.chunk.index,
      quote: bestQuoteForText(source.chunk.text, sentenceText) || source.quote,
    }));
    sentences.push({ text: sentenceText, citations });
  }

  if (sentences.length === 0) {
    return { ok: false, sentences: [], dropped };
  }
  return { ok: true, sentences, dropped };
}

/**
 * Build a document summary. The default summary quotes exact sentences from
 * the saved text. When a local model is used, every generated sentence must
 * have a valid citation and be supported by the cited text. Otherwise the
 * extractive summary is returned with a clear note.
 */
export async function summarizeDocument(
  document: DocumentFile,
  chunks: TextChunk[],
  options: SummarizeOptions = {},
): Promise<DocumentSummary> {
  const prepared = prepareDocument(document, chunks);
  const maxSummary = Math.max(1, Math.trunc(options.maxSummary ?? MAX_SUMMARY_SENTENCES));
  const extractive = buildExtractiveSummary(
    document,
    prepared.sentences,
    prepared.terms,
    maxSummary,
    prepared.chunks.length,
  );
  if (prepared.sentences.length === 0 || prepared.chunks.length === 0) return extractive;
  if (!options.useLocalModel) return extractive;
  if (!options.generator) {
    return {
      ...extractive,
      note: 'The local answer model is not available in this browser, so this summary is quoted directly from the document.',
    };
  }

  const maxSources = Math.max(1, Math.trunc(options.maxSources ?? 3));
  const maxLocalSentences = Math.max(
    1,
    Math.trunc(options.maxSummary ?? MAX_LOCAL_SUMMARY_SENTENCES),
  );
  const sources = buildSummarySources(prepared, document, maxSources);

  try {
    options.onProgress?.({ stage: 'Preparing document sources', percent: 5 });
    const raw = await options.generator({
      question: `Summarize ${document.name}`,
      messages: buildSummaryPrompt(document.name, sources),
      maxNewTokens: options.maxNewTokens ?? ANSWER_MAX_NEW_TOKENS,
      signal: options.signal,
      onProgress: options.onProgress,
    });
    if (options.signal?.aborted) throw new AnswerCancelledError();
    const parsed = parseModelSummary(raw, sources, maxLocalSentences);
    if (!parsed.ok) {
      options.onProgress?.({ stage: 'Local summary could not be verified', percent: 100 });
      return {
        ...extractive,
        note: 'The local model summary could not be verified against the document, so this summary is quoted directly from the document instead.',
      };
    }
    options.onProgress?.({ stage: 'Summary checked against the document', percent: 100 });
    return {
      documentId: document.id,
      documentName: document.name,
      method: 'local-model',
      sentences: parsed.sentences,
      note:
        parsed.dropped > 0
          ? 'Some sentences from the local model were left out because the document text did not support them.'
          : null,
      sourceCount: prepared.chunks.length,
    };
  } catch (error) {
    if (
      error instanceof AnswerCancelledError ||
      (error instanceof Error && error.name === 'AbortError') ||
      options.signal?.aborted
    ) {
      throw error instanceof AnswerCancelledError ? error : new AnswerCancelledError();
    }
    options.onProgress?.({ stage: 'Local model unavailable', percent: 100 });
    return {
      ...extractive,
      note: 'The local model could not create a summary, so this summary is quoted directly from the document.',
    };
  }
}

function cosineTokenMaps(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (const value of a.values()) normA += value * value;
  for (const [token, value] of b) {
    normB += value * value;
    const other = a.get(token);
    if (other !== undefined) dot += other * value;
  }
  if (normA === 0 || normB === 0) return 0;
  const score = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Number.isFinite(score) ? Math.max(0, Math.min(1, score)) : 0;
}

function documentTokenCounts(chunks: TextChunk[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const chunk of chunks) {
    for (const token of tokenize(chunk.text)) {
      counts.set(token, (counts.get(token) ?? 0) + 1);
    }
  }
  return counts;
}

function embeddingMap(records: ChunkEmbedding[] | undefined): Map<string, Float32Array> {
  const map = new Map<string, Float32Array>();
  if (!records) return map;
  for (const record of records) {
    if (
      record &&
      typeof record.chunkId === 'string' &&
      record.vector instanceof Float32Array &&
      record.vector.length > 0 &&
      record.vector.length === record.dimensions
    ) {
      map.set(record.chunkId, record.vector);
    }
  }
  return map;
}

function chunkMeaningScore(
  leftChunkId: string,
  rightChunkId: string,
  leftVectors: Map<string, Float32Array>,
  rightVectors: Map<string, Float32Array>,
): number | null {
  const left = leftVectors.get(leftChunkId);
  const right = rightVectors.get(rightChunkId);
  if (!left || !right || left.length !== right.length) return null;
  const score = cosineSimilarity(left, right);
  return Number.isFinite(score) ? score : null;
}

function toTopicMap(items: TopicItem[]): Map<string, TopicItem> {
  const map = new Map<string, TopicItem>();
  for (const item of items) {
    if (!map.has(item.stem)) map.set(item.stem, item);
  }
  return map;
}

/**
 * Compare two documents. All similarities and differences are backed by exact
 * quotes from each document. Stored chunk embeddings are used when both
 * documents have them; otherwise the comparison uses saved text only.
 */
export function compareDocuments(
  documentA: DocumentFile,
  chunksA: TextChunk[],
  documentB: DocumentFile,
  chunksB: TextChunk[],
  options: CompareDocumentsOptions = {},
): DocumentComparison {
  const preparedA = prepareDocument(documentA, chunksA);
  const preparedB = prepareDocument(documentB, chunksB);
  const maxMatches = Math.max(0, Math.trunc(options.maxMatches ?? 5));
  const maxUnique = Math.max(0, Math.trunc(options.maxUnique ?? 3));

  const lexicalSimilarity = cosineTokenMaps(
    documentTokenCounts(preparedA.chunks),
    documentTokenCounts(preparedB.chunks),
  );

  const leftVectors = embeddingMap(options.embeddingsA);
  const rightVectors = embeddingMap(options.embeddingsB);
  let embeddingSimilarity: number | null = null;
  for (const leftChunk of preparedA.chunks) {
    for (const rightChunk of preparedB.chunks) {
      const score = chunkMeaningScore(leftChunk.id, rightChunk.id, leftVectors, rightVectors);
      if (score === null) continue;
      if (embeddingSimilarity === null || score > embeddingSimilarity) {
        embeddingSimilarity = score;
      }
    }
  }

  const topicsA = toTopicMap([
    ...buildTopics(
      preparedA.sentences,
      preparedA.terms,
      MAX_TOPICS,
      buildKeywords(preparedA.sentences, preparedA.terms, MAX_KEYWORDS),
    ),
    ...buildKeywords(preparedA.sentences, preparedA.terms, 30),
  ]);
  const topicsB = toTopicMap([
    ...buildTopics(
      preparedB.sentences,
      preparedB.terms,
      MAX_TOPICS,
      buildKeywords(preparedB.sentences, preparedB.terms, MAX_KEYWORDS),
    ),
    ...buildKeywords(preparedB.sentences, preparedB.terms, 30),
  ]);

  const sharedTopics: SharedTopic[] = [];
  for (const [stem, left] of topicsA) {
    const right = topicsB.get(stem);
    if (!right) continue;
    sharedTopics.push({
      term: left.term,
      stem,
      left,
      right,
    });
  }
  sharedTopics.sort(
    (a, b) =>
      b.left.score + b.right.score - (a.left.score + a.right.score) ||
      a.term.localeCompare(b.term),
  );

  const keywordsA = buildKeywords(preparedA.sentences, preparedA.terms, 30);
  const keywordsB = buildKeywords(preparedB.sentences, preparedB.terms, 30);
  const keywordMapA = toTopicMap(keywordsA);
  const keywordMapB = toTopicMap(keywordsB);
  const onlyInA = keywordsA
    .filter((item) => !keywordMapB.has(item.stem))
    .slice(0, 5);
  const onlyInB = keywordsB
    .filter((item) => !keywordMapA.has(item.stem))
    .slice(0, 5);

  // Limit sentence comparisons for very large documents. The most important
  // sentences are compared first.
  const rankedA = [...preparedA.sentences].sort(
    (a, b) =>
      sentenceImportance(b, preparedA.terms) - sentenceImportance(a, preparedA.terms) ||
      a.order - b.order,
  );
  const rankedB = [...preparedB.sentences].sort(
    (a, b) =>
      sentenceImportance(b, preparedB.terms) - sentenceImportance(a, preparedB.terms) ||
      a.order - b.order,
  );
  const candidatesA = rankedA.slice(0, 80);
  const candidatesB = rankedB.slice(0, 80);

  interface PairCandidate {
    left: SourceSentence;
    right: SourceSentence;
    textScore: number;
    meaningScore: number | null;
    score: number;
  }
  const pairs: PairCandidate[] = [];
  for (const left of candidatesA) {
    for (const right of candidatesB) {
      const textScore = cosineTokenMaps(left.tokenCounts, right.tokenCounts);
      const meaningScore = chunkMeaningScore(
        left.chunk.id,
        right.chunk.id,
        leftVectors,
        rightVectors,
      );
      const textQualifies = textScore >= COMPARISON_SIMILARITY_THRESHOLD;
      const meaningQualifies =
        meaningScore !== null &&
        meaningScore >= COMPARISON_MEANING_THRESHOLD &&
        textScore >= 0.1;
      if (!textQualifies && !meaningQualifies) continue;
      const score =
        meaningScore !== null
          ? textScore * 0.4 + Math.max(0, meaningScore) * 0.6
          : textScore;
      pairs.push({ left, right, textScore, meaningScore, score });
    }
  }
  pairs.sort(
    (a, b) =>
      b.score - a.score ||
      b.textScore - a.textScore ||
      a.left.order - b.left.order ||
      a.right.order - b.right.order,
  );
  const usedLeft = new Set<number>();
  const usedRight = new Set<number>();
  const similarities: ComparisonMatch[] = [];
  for (const pair of pairs) {
    if (similarities.length >= maxMatches) break;
    if (usedLeft.has(pair.left.order) || usedRight.has(pair.right.order)) continue;
    usedLeft.add(pair.left.order);
    usedRight.add(pair.right.order);
    similarities.push({
      left: citationForSentence(pair.left),
      right: citationForSentence(pair.right),
      textScore: pair.textScore,
      meaningScore: pair.meaningScore,
      score: pair.score,
    });
  }

  const valueCandidates: {
    left: SourceSentence;
    right: SourceSentence;
    leftValues: string[];
    rightValues: string[];
    textScore: number;
  }[] = [];
  for (const left of candidatesA) {
    const leftValues = extractNumbers(left.text);
    if (leftValues.length === 0) continue;
    for (const right of candidatesB) {
      const rightValues = extractNumbers(right.text);
      if (rightValues.length === 0) continue;
      if (
        leftValues.length === rightValues.length &&
        leftValues.every((value) => rightValues.includes(value))
      ) {
        continue;
      }
      const textScore = cosineTokenMaps(left.tokenCounts, right.tokenCounts);
      if (textScore < COMPARISON_DIFFERENCE_TEXT_THRESHOLD) continue;
      valueCandidates.push({ left, right, leftValues, rightValues, textScore });
    }
  }
  valueCandidates.sort(
    (a, b) =>
      b.textScore - a.textScore ||
      a.left.order - b.left.order ||
      a.right.order - b.right.order,
  );
  const valueDifferences: ComparisonValueDifference[] = [];
  const usedValueLeft = new Set<number>();
  const usedValueRight = new Set<number>();
  for (const item of valueCandidates) {
    if (valueDifferences.length >= 3) break;
    if (usedValueLeft.has(item.left.order) || usedValueRight.has(item.right.order)) continue;
    usedValueLeft.add(item.left.order);
    usedValueRight.add(item.right.order);
    valueDifferences.push({
      left: citationForSentence(item.left),
      right: citationForSentence(item.right),
      leftValues: item.leftValues,
      rightValues: item.rightValues,
      textScore: item.textScore,
    });
  }

  const uniqueSentences = (
    ranked: SourceSentence[],
    other: SourceSentence[],
    ownVectors: Map<string, Float32Array>,
    otherVectors: Map<string, Float32Array>,
    ownIsLeft: boolean,
  ): CitedSentence[] => {
    const result: CitedSentence[] = [];
    for (const sentence of ranked) {
      if (result.length >= maxUnique) break;
      let bestText = 0;
      let bestMeaning: number | null = null;
      for (const candidate of other) {
        const textScore = cosineTokenMaps(sentence.tokenCounts, candidate.tokenCounts);
        if (textScore > bestText) bestText = textScore;
        const meaningScore = ownIsLeft
          ? chunkMeaningScore(sentence.chunk.id, candidate.chunk.id, ownVectors, otherVectors)
          : chunkMeaningScore(candidate.chunk.id, sentence.chunk.id, otherVectors, ownVectors);
        if (
          meaningScore !== null &&
          (bestMeaning === null || meaningScore > bestMeaning)
        ) {
          bestMeaning = meaningScore;
        }
      }
      if (bestText >= 0.45) continue;
      if (bestMeaning !== null && bestMeaning >= 0.5) continue;
      result.push({ text: sentence.quote, citation: citationForSentence(sentence) });
    }
    return result;
  };

  const onlyInAKeyPoints = uniqueSentences(
    rankedA,
    preparedB.sentences,
    leftVectors,
    rightVectors,
    true,
  );
  const onlyInBKeyPoints = uniqueSentences(
    rankedB,
    preparedA.sentences,
    rightVectors,
    leftVectors,
    false,
  );

  return {
    documentA: { id: documentA.id, name: documentA.name },
    documentB: { id: documentB.id, name: documentB.name },
    lexicalSimilarity,
    embeddingSimilarity,
    sharedTopics: sharedTopics.slice(0, 8),
    onlyInA,
    onlyInB,
    similarities,
    valueDifferences,
    onlyInAKeyPoints,
    onlyInBKeyPoints,
    sentenceCountA: preparedA.sentences.length,
    sentenceCountB: preparedB.sentences.length,
    note:
      embeddingSimilarity === null
        ? 'Saved embeddings were not available for one or both documents. This comparison used the saved text only.'
        : null,
  };
}
