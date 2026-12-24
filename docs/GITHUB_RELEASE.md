# GitHub and Resume Preparation

## 1. Repository name

`localrag` (or `LocalRAG`).

## 2. Short description (GitHub "About")

Local, privacy-first document workspace that runs in the browser: upload PDF,
TXT and Markdown, search by keyword or meaning, get cited answers, summarize,
compare and back up documents. No backend, no account, no analytics. Offline
PWA.

## 3. Topics (GitHub)

`rag` `local-first` `privacy` `offline` `pwa` `react` `typescript` `vite`
`bm25` `embeddings` `semantic-search` `transformers-js` `indexeddb`
`web-workers` `pdfjs` `vercel` `accessibility` `client-side`

## 4. Longer description (for portfolio or job application)

LocalRAG is a fully client-side document workspace built with React and
TypeScript. It extracts text from PDF, TXT and Markdown files, chunks it, and
supports keyword search (BM25), semantic search (MiniLM embeddings) and hybrid
search (Reciprocal Rank Fusion). It can answer questions with citations, build
extractive and model-assisted summaries, compare two documents, and export or
restore backups. All data stays in the browser (IndexedDB, localStorage, Cache
Storage). Optional local models (MiniLM for embeddings, Qwen2.5-0.5B for
answers and summaries) run in Web Workers with WebGPU or WASM. The app works
offline as a PWA and is deployable as a static site.

## 5. Resume project bullets

Use 4 to 6 of these. Keep numbers only where the code supports them.

- Built a privacy-first, fully client-side document workspace (React 19,
  TypeScript, Vite) with no backend: upload, extract, chunk, search, answer,
  summarize, compare and back up PDF/TXT/Markdown documents in the browser.
- Implemented hybrid search combining BM25 keyword ranking and cosine
  similarity over `all-MiniLM-L6-v2` embeddings (384 dimensions) with
  Reciprocal Rank Fusion; added filters, multi-document scope, sorting and
  load-more.
- Added grounded answers and summaries: a Qwen2.5-0.5B-Instruct model runs in
  a Web Worker and every generated sentence is checked against the cited
  document text; unsupported sentences are dropped and a quoted fallback is
  used.
- Designed document comparison that finds shared topics, similar passages,
  value differences and unique points, using embeddings when available and
  falling back to lexical similarity.
- Implemented backup and restore with ZIP archives, validation before changes,
  duplicate handling (skip, copy with new ids, replace) and transactional
  rollback on failure.
- Built an analytics page from real local data: counts, storage bytes,
  processing and embedding coverage, chunk sizes, timings, search activity,
  plus CSV and JSON export.
- Made the app a PWA with a service worker that precaches the app shell and
  caches heavy optional files on first use; added offline navigation and
  deep-link reload support.
- Added accessibility support: keyboard navigation, skip link, focus traps in
  dialogs and drawer, visible focus, 12 px minimum text, responsive overflow
  handling and fallback messages for missing browser features.
- Wrote automated tests: Vitest unit tests (storage, search, insights,
  backups, analytics) and Playwright end-to-end tests (Chrome, Edge, Firefox)
  including accessibility and production-build checks.
- Configured a static Vercel deployment with CSP, cache headers, route rewrites
  and no-cache for the service worker and manifest.

## 6. Interview talking points

- Why no backend: privacy and offline use. Data stays in IndexedDB and
  localStorage. Trade-off: storage and compute limits of the browser.
- Why RRF instead of a single score: keyword and meaning scores are on
  different scales; RRF needs only ranks, so it is stable.
- Why chunk at 1000 characters with 150 overlap: keeps context for embeddings
  while staying small enough for the 384-dimension model.
- Why validate model output sentence by sentence: small models hallucinate;
  grounding keeps answers tied to source text.
- Why cache heavy files at runtime: keeps first load small (about 96 kB
  gzipped main script) while still allowing offline use after first visit.
- Why Web Workers: keeps the UI responsive during model download and
  embedding.

## 7. Do not claim

- Do not claim a live deployment URL unless it exists.
- Do not claim measured accuracy or speedup numbers not in the code or tests.
- Do not claim Safari or mobile-device testing; only Chrome, Edge and Firefox
  on Windows were tested.