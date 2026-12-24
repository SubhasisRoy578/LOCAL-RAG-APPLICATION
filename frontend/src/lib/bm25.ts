/**
 * Local BM25 keyword search.
 * BM25 scores a chunk by the query words it contains, weighted by how rare
 * each word is in the searched chunks and adjusted for chunk length.
 */

const K1 = 1.5;
const B = 0.75;

export interface Bm25Document {
  id: string;
  text: string;
}

export interface Bm25Hit {
  id: string;
  /** BM25 score. Always greater than 0. */
  score: number;
  /** Position in the ranked keyword list, starting at 1. */
  rank: number;
  /** Query terms found in this document. */
  matchedTerms: string[];
}

/** Common English words that do not help keyword search. */
const STOPWORDS = new Set([
  'a', 'about', 'after', 'again', 'all', 'also', 'am', 'an', 'and', 'any', 'are', 'as', 'at',
  'be', 'because', 'been', 'before', 'being', 'between', 'both', 'but', 'by', 'can', 'could',
  'did', 'do', 'does', 'doing', 'down', 'during', 'each', 'every', 'few', 'for', 'from',
  'further',
  'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'him', 'his', 'how', 'i', 'if',
  'in', 'into', 'is', 'it', 'its', 'just', 'me', 'more', 'most', 'my', 'no', 'nor', 'not',
  'now', 'of', 'off', 'on', 'once', 'only', 'or', 'other', 'our', 'ours', 'out', 'over', 'own',
  'same', 'she', 'should', 'so', 'some', 'such', 'than', 'that', 'the', 'their', 'theirs',
  'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too', 'under',
  'until', 'up', 'very', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while', 'who',
  'whom', 'why', 'will', 'with', 'would', 'you', 'your', 'yours',
]);

/** Split text into lowercase search terms. Stopwords and one-letter words are dropped. */
export function tokenize(text: string): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const terms: string[] = [];
  for (const word of words) {
    if (word.length < 2 || STOPWORDS.has(word)) continue;
    terms.push(stemPlural(word));
  }
  return terms;
}

/** Remove a simple trailing plural "s" so "rates" and "rate" match. */
function stemPlural(word: string): string {
  if (
    word.length > 3 &&
    word.endsWith('s') &&
    !word.endsWith('ss') &&
    !word.endsWith('us') &&
    !word.endsWith('is')
  ) {
    return word.slice(0, -1);
  }
  return word;
}

/** Query terms in order, without duplicates. */
export function queryTerms(query: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const term of tokenize(query)) {
    if (seen.has(term)) continue;
    seen.add(term);
    terms.push(term);
  }
  return terms;
}

interface IndexedDocument {
  length: number;
  order: number;
  termFrequency: Map<string, number>;
}

/** In-memory BM25 index over a set of text chunks. */
export class Bm25Index {
  private readonly documents = new Map<string, IndexedDocument>();
  private readonly postings = new Map<string, Map<string, number>>();
  private readonly documentCount: number;
  private readonly averageLength: number;

  constructor(documents: Bm25Document[]) {
    let totalLength = 0;
    documents.forEach((doc, order) => {
      const terms = tokenize(doc.text);
      if (terms.length === 0) return;
      const termFrequency = new Map<string, number>();
      for (const term of terms) {
        termFrequency.set(term, (termFrequency.get(term) ?? 0) + 1);
      }
      this.documents.set(doc.id, { length: terms.length, order, termFrequency });
      totalLength += terms.length;
      for (const term of termFrequency.keys()) {
        let posting = this.postings.get(term);
        if (!posting) {
          posting = new Map<string, number>();
          this.postings.set(term, posting);
        }
        posting.set(doc.id, termFrequency.get(term) ?? 0);
      }
    });
    this.documentCount = this.documents.size;
    this.averageLength = this.documentCount > 0 ? totalLength / this.documentCount : 0;
  }

  get size(): number {
    return this.documentCount;
  }

  /** Return chunks that contain at least one query term, best score first. */
  search(query: string, limit?: number): Bm25Hit[] {
    if (this.documentCount === 0) return [];
    const terms = queryTerms(query);
    if (terms.length === 0) return [];

    const scores = new Map<string, number>();
    const matched = new Map<string, string[]>();

    for (const term of terms) {
      const posting = this.postings.get(term);
      if (!posting) continue;
      const df = posting.size;
      const idf = Math.log(1 + (this.documentCount - df + 0.5) / (df + 0.5));
      for (const [docId, tf] of posting) {
        const doc = this.documents.get(docId);
        if (!doc) continue;
        const lengthNorm = 1 - B + (B * doc.length) / this.averageLength;
        const termScore = idf * ((tf * (K1 + 1)) / (tf + K1 * lengthNorm));
        scores.set(docId, (scores.get(docId) ?? 0) + termScore);
        const list = matched.get(docId);
        if (list) list.push(term);
        else matched.set(docId, [term]);
      }
    }

    const hits = [...scores.entries()]
      .filter(([, score]) => score > 0)
      .map(([id, score]) => ({
        id,
        score,
        matchedTerms: matched.get(id) ?? [],
        order: this.documents.get(id)?.order ?? Number.MAX_SAFE_INTEGER,
      }))
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .map((hit, index) => ({
        id: hit.id,
        score: hit.score,
        matchedTerms: hit.matchedTerms,
        rank: index + 1,
      }));

    return typeof limit === 'number' ? hits.slice(0, Math.max(0, limit)) : hits;
  }
}
