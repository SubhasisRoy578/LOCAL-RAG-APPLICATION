import { queryTerms } from '@/lib/bm25';

const MAX_TERMS = 32;
const ELLIPSIS = '…';

export interface HighlightSegment {
  text: string;
  highlighted: boolean;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Search terms to highlight in result text. Uses the same tokens as BM25
 * search so the highlights match the words that were searched.
 */
export function highlightTerms(query: string): string[] {
  const terms = queryTerms(query);
  if (terms.length > 0) return terms.slice(0, MAX_TERMS);
  // A query with only stopwords has no BM25 terms. Still highlight long words.
  const raw = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(raw.filter((word) => word.length >= 2))].slice(0, MAX_TERMS);
}

/** Build a case-insensitive pattern that also matches a simple plural "s". */
export function buildHighlightPattern(query: string): RegExp | null {
  const terms = highlightTerms(query);
  if (terms.length === 0) return null;
  const parts = [...terms].sort((a, b) => b.length - a.length).map(escapeRegExp);
  return new RegExp(`(?<![\\p{L}\\p{N}])(${parts.join('|')})s?(?![\\p{L}\\p{N}])`, 'giu');
}

/** Split text into plain and highlighted parts for the query. */
export function splitHighlightedText(text: string, query: string): HighlightSegment[] {
  if (text.length === 0) return [];
  const pattern = buildHighlightPattern(query);
  if (!pattern) return [{ text, highlighted: false }];

  const segments: HighlightSegment[] = [];
  let lastIndex = 0;
  let match = pattern.exec(text);
  while (match !== null) {
    if (match[0].length === 0) {
      pattern.lastIndex += 1;
    } else {
      if (match.index > lastIndex) {
        segments.push({ text: text.slice(lastIndex, match.index), highlighted: false });
      }
      segments.push({ text: match[0], highlighted: true });
      lastIndex = match.index + match[0].length;
    }
    match = pattern.exec(text);
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), highlighted: false });
  }
  return segments.length > 0 ? segments : [{ text, highlighted: false }];
}

/** Index of the first query word in text, or -1. */
export function findFirstKeywordIndex(text: string, query: string): number {
  const pattern = buildHighlightPattern(query);
  if (!pattern) return -1;
  const match = pattern.exec(text);
  return match ? match.index : -1;
}

/**
 * Build a short text window for a result. When the query words appear in the
 * chunk, the window starts near the first match so the relevant text is shown.
 */
export function makeSnippet(text: string, query: string, maxLength = 320): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (maxLength <= 0) return '';
  if (clean.length <= maxLength) return clean;

  const matchIndex = findFirstKeywordIndex(clean, query);
  let start = 0;
  if (matchIndex >= 0 && matchIndex > maxLength * 0.4) {
    const candidate = Math.max(0, matchIndex - Math.floor(maxLength * 0.25));
    const nextSpace = clean.indexOf(' ', candidate);
    if (nextSpace !== -1 && nextSpace < matchIndex && nextSpace - candidate < 24) {
      start = nextSpace + 1;
    } else {
      start = candidate;
    }
  }

  let end = Math.min(clean.length, start + maxLength);
  if (end < clean.length) {
    const lastSpace = clean.lastIndexOf(' ', end);
    if (lastSpace > start + maxLength * 0.6) end = lastSpace;
  }

  const prefix = start > 0 ? ELLIPSIS : '';
  const suffix = end < clean.length ? ELLIPSIS : '';
  return `${prefix}${clean.slice(start, end).trim()}${suffix}`;
}

/** Snippet with match segments ready to render. */
export function buildHighlightedSnippet(
  text: string,
  query: string,
  maxLength = 320,
): HighlightSegment[] {
  return splitHighlightedText(makeSnippet(text, query, maxLength), query);
}
