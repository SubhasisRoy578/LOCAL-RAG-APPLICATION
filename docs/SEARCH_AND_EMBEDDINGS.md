# Search, Embeddings and Evaluation

This document explains the search and embedding algorithms used by LocalRAG.
All constants and formulas are taken from `frontend/src/lib`.

## 1. Chunking

Source: `frontend/src/lib/chunk.ts`

- Chunk size: 1000 characters.
- Overlap: 150 characters.
- Chunks never span two pages. Each page is chunked on its own.
- A chunk tries to end at a space or new line so words stay whole.
- Minimum cut point is half the chunk size.
- Empty chunks are dropped.
- Chunking yields to the browser every 24 chunks so large documents stay
  responsive and can be cancelled.

## 2. Text normalization

Source: `frontend/src/lib/extract.ts`

- Line endings are normalized to `\n`.
- Control characters are replaced with spaces.
- Runs of spaces, tabs and similar characters become one space.
- Each line is trimmed.
- Three or more blank lines collapse to two.
- PDFs are read page by page with `pdfjs-dist`. Scanned image PDFs yield no
  text and are rejected.

## 3. Tokenization (shared by BM25 and insights)

Source: `frontend/src/lib/bm25.ts`

- Text is lowercased.
- Words are matched with `/[\p{L}\p{N}]+/gu`.
- Stopwords (common English words) are removed.
- One-letter words are removed.
- A simple plural stem removes a trailing `s` unless the word ends in `ss`,
  `us` or `is`.

## 4. BM25 keyword search

Source: `frontend/src/lib/bm25.ts`

Standard BM25 with these constants:

- `K1 = 1.5`
- `B = 0.75`

For each query term the score added to a chunk is:

```
idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * docLength / avgLength))
```

where:

- `tf` = term frequency in the chunk.
- `idf` = `ln(1 + (N - df + 0.5) / (df + 0.5))`.
- `N` = number of chunks in the index.
- `df` = number of chunks that contain the term.
- `docLength` = number of tokens in the chunk.
- `avgLength` = average chunk length in tokens.

Chunks with no query term score zero and are left out. Results are sorted by
score, then by original order.

## 5. Embeddings

Source: `frontend/src/lib/embeddingConfig.ts`, `frontend/src/lib/embeddings.ts`

- Model: `Xenova/all-MiniLM-L6-v2` (shown as `all-MiniLM-L6-v2`).
- Dimensions: 384.
- Runtime: `@huggingface/transformers` in a Web Worker.
- Backends: WebGPU or WASM. The worker picks one and reports it.
- Batch size: 16 chunks per request (max 64).
- Retry: the whole job is tried up to 2 times. A failed or stopped worker is
  replaced before retry.
- Timeout: 90 seconds without a worker message stops the job and retries.
- Cancel: stops the worker at once and rejects with `EmbeddingCancelledError`.
- Reuse: chunks that already have a valid saved embedding are skipped. A retry
  continues from saved chunks.
- Each finished batch is saved before the next starts, so a crash or cancel
  keeps completed work.
- Identical text inside one batch shares one embedding.

Saved embeddings are validated by model id, dimensions (384) and vector shape.

## 6. Cosine similarity

Source: `frontend/src/lib/search.ts` (`cosineSimilarity`)

Standard cosine similarity of two vectors. Returns 0 for empty, zero or
unequal vectors. Scores are finite-checked.

## 7. Semantic search

Source: `frontend/src/lib/search.ts` (`semanticSearch`)

1. Load chunks with valid saved embeddings in scope.
2. Embed the query with the local model.
3. Compute cosine similarity between the query vector and each chunk vector.
4. Keep chunks with similarity >= `MIN_SIMILARITY` (0.3).
5. Sort by similarity, then by document id and chunk index.
6. Return the top `limit` (default 8).

Chunks without embeddings are skipped. The number of skipped documents is
reported.

## 8. Hybrid search (RRF)

Source: `frontend/src/lib/search.ts` (`hybridSearch`)

1. Build a BM25 keyword list over every saved chunk in scope.
   Weak keyword hits are removed: a hit must score at least half of the best
   keyword score (`KEYWORD_MIN_RATIO = 0.5`).
2. If embeddings exist, embed the query and build a meaning list of chunks with
   similarity >= 0.3. Rank them.
3. Merge both lists with Reciprocal Rank Fusion:

```
rrfScore = semanticWeight / (rrfK + semanticRank)
         + keywordWeight / (rrfK + keywordRank)
```

Constants:

- `RRF_K = 60`
- `RRF_SEMANTIC_WEIGHT = 1`
- `RRF_KEYWORD_WEIGHT = 1.5` (keyword ranks are compact; meaning lists often
  hold several close chunks from the same document)

A chunk that appears in only one list gets only that part. Chunks in neither
list are dropped. Results are sorted by RRF score, then by semantic score,
then by keyword score, then by document id and chunk index.

The keyword weight and RRF constant can be overridden per call.

## 9. Answer grounding

Source: `frontend/src/lib/answer.ts`

Constants:

- `MAX_ANSWER_SOURCES = 3`
- `MAX_ANSWER_SENTENCES = 4`
- `MAX_QUOTE_LENGTH = 360`
- `MIN_ANSWER_SIMILARITY = 0.45`
- `MIN_KEYWORD_COVERAGE = 0.5`
- `MIN_GROUNDING_COVERAGE = 0.6`

Evidence selection: a match is kept when it has enough keyword or meaning
overlap. A meaning match needs similarity >= 0.45. A keyword match needs at
least half of the meaningful query words present (or one word when the query
has one word).

Local model answer rules:

- Every sentence must cite at least one source number.
- Citation numbers must be valid.
- At least 60% of the content words in the sentence must appear in the cited
  source text.
- Every number in the sentence must also appear in a cited source.
- Sentences that fail are dropped. If none survive, the quoted answer is used
  with a note.

## 10. Insights algorithms

Source: `frontend/src/lib/insights.ts`

- Terms are scored with `(1 + ln(count)) * idf`, where idf uses chunk-level
  document frequency.
- Phrases are two-word sequences that appear at least twice, scored by count
  and term score.
- Keywords: top terms by score, each linked to the best sentence containing
  the term.
- Topics: top phrases, falling back to keywords when no phrase qualifies.
- Summary: sentences ranked by importance (term weight, position boost,
  signal boost for numbers and rules, length factor). Near-duplicate sentences
  (80% token overlap) are skipped. Up to 4 sentences, in original order.
- Key facts: sentences containing numbers, rules or definitions, up to 5.
- Comparison:
  - Lexical similarity: cosine similarity of document token counts.
  - Embedding similarity: best chunk-level cosine similarity when both
    documents have embeddings.
  - Shared topics: topics present in both documents.
  - Similar passages: up to 5 pairs with text similarity >= 0.5, or meaning
    similarity >= 0.55 with text similarity >= 0.1.
  - Value differences: pairs of sentences with similar wording (>= 0.45) and
    different numbers.
  - Points unique to one document: sentences with no close match in the other
    (text < 0.45 and meaning < 0.5).

## 11. Evaluation metrics

LocalRAG has no ground-truth benchmark in the app. Evaluation is done by the
test suite and by measured runtime data.

### 11.1 Test-based checks

- Unit tests (Vitest) cover BM25, cosine similarity, hybrid search, filters,
  highlighting, citations, answer grounding, storage and model cache status.
- Insight tests use real fixture documents and check that every citation quote
  is an exact substring of its saved chunk.
- Backup tests check ZIP round-trips, damaged files, duplicate handling and
  rollback.
- Analytics tests compare computed numbers against actual stored data and
  events.
- End-to-end tests (Playwright, Chrome/Edge/Firefox) check user flows and
  accessibility.
- Production tests check console errors, failed requests, routing, PWA files
  and offline use.

### 11.2 Measured runtime metrics

The Analytics page reports measured values, not estimates:

- Document, workspace, chunk and embedding counts.
- Processing success and failure rates with reasons.
- Embedding coverage per document.
- Storage usage in bytes (text, chunks, embeddings, metadata).
- Chunk size range (min, max, average characters).
- Embedding timings (only for runs after this version was saved).
- Search activity: searches per day, top queries, frequent topics.

### 11.3 Limits of these metrics

- Timings only exist for runs made after the current version was saved.
  Documents from older versions still count in counts and storage, but have
  no timing data.
- Analytics events are capped at 500. Older events are dropped.
- Search activity also includes saved search history entries not in the event
  list.
- No accuracy metric is computed against labels. The app reports counts and
  timings only.