# LocalRAG Architecture

This document describes how LocalRAG is built and how data moves through it.
All statements here are based on the source code in `frontend/src`.

## 1. Overview

LocalRAG is a single-page web app. It has no backend and no database server.
The browser stores all data. A static host (such as Vercel) serves the built
files only.

- Framework: React 19 with React Router 7.
- Build tool: Vite 8 with TypeScript.
- Styling: Tailwind CSS 4.
- Language: TypeScript (strict).
- Storage: `localStorage`, IndexedDB and Cache Storage.
- AI: optional local models via `@huggingface/transformers` in Web Workers.
- PDF reading: `pdfjs-dist` in the browser.

## 2. Folder layout

```
frontend/
├── public/              # manifest, icons, theme-init.js
├── src/
│   ├── App.tsx          # routes, pages loaded on demand
│   ├── main.tsx         # theme and PWA init, React root
│   ├── components/      # UI, layout, document, workspace, search
│   ├── context/         # App state and browser storage sync
│   ├── lib/             # extraction, chunking, BM25, search, answers, storage, PWA
│   ├── pages/           # one file per page
│   ├── types/           # shared TypeScript types
│   └── workers/         # embedding and answer model workers
├── sw-template.js       # service worker template
├── vite.config.ts       # build, CSP injection, service worker generation
└── tests/               # Vitest unit tests and fixtures
```

## 3. Application state

`AppContext` (`src/context/AppContext.tsx`) holds workspaces, documents,
settings, search history, findings and analytics events. It reads from
`localStorage` on start and writes back on change. It also opens IndexedDB for
document text, chunks and embeddings.

Each page is loaded on demand with `React.lazy` so the first screen ships less
JavaScript.

## 4. Data storage

Three browser stores are used.

### 4.1 localStorage

Keys (all under the `localrag.` prefix):

- `localrag.workspaces` — workspace list.
- `localrag.documents` — document metadata.
- `localrag.settings` — settings.
- `localrag.searchHistory` — saved searches.
- `localrag.findings` — saved findings.
- `localrag.analytics` — activity events (capped at 500).
- `localrag.theme` — theme preference.
- `.backup` copies of damaged data (recovery).

### 4.2 IndexedDB

Database name `localrag`, version 2. Stores:

- `documentText` — full extracted text and pages.
- `documentChunks` — text chunks with offsets and page numbers.
- `chunkEmbeddings` — embedding vectors per chunk.

Each store has a `documentId` index for fast per-document reads and deletes.

### 4.3 Cache Storage

- `localrag-precache-<version>` — app shell and page chunks (service worker).
- `transformers-cache` — model files downloaded from Hugging Face.

## 5. Document processing flow

1. User picks a PDF, TXT or MD file (max 25 MB).
2. `extract.ts` reads the file in the browser.
   - PDF: `pdfjs-dist` extracts text per page. Scanned image PDFs yield no text
     and are rejected.
   - TXT/MD: read as text, normalized.
3. `chunk.ts` splits each page into chunks of about 1000 characters with 150
   characters of overlap. Chunks never span two pages.
4. Text, chunks and metadata are saved to IndexedDB and `localStorage`.
5. Embeddings are optional. The user can create them later. They run in the
   embedding worker and are saved per chunk.

Processing is cancellable and reports progress. Errors are stored on the
document so the UI can show them.

## 6. Search flow

Three search modes exist: keyword, semantic and hybrid.

- Keyword: BM25 over every saved chunk in scope. No model needed.
- Semantic: the query is embedded with `all-MiniLM-L6-v2`, then chunks are
  ranked by cosine similarity. Needs embeddings.
- Hybrid: both lists are built, then merged with Reciprocal Rank Fusion (RRF).

Scope can be a workspace, one document, or several selected documents. Filters
(file type, date) and sorting apply after retrieval.

See `docs/SEARCH_AND_EMBEDDINGS.md` for the algorithms and constants.

## 7. Answers

1. Hybrid search retrieves matches.
2. `selectAnswerEvidence` keeps only matches with enough keyword or meaning
   overlap.
3. If no local model is used, the answer quotes the best sentence from each
   evidence chunk.
4. If the local model (`Qwen2.5-0.5B-Instruct`) is used, it writes an answer.
   Every sentence is checked against the cited chunk text. Sentences that are
   not supported are dropped. If none survive, the quoted answer is used with a
   note.

## 8. Insights

The Insights page works on saved chunks only.

- Summary: extractive by default (ranked sentences). Optional local model
  summary, checked sentence by sentence.
- Keywords and topics: term and phrase frequency with chunk-level IDF.
- Key facts: sentences that contain numbers, rules or definitions.
- Comparison: shared topics, similar passages, value differences and points
  unique to each document. Uses embeddings when both documents have them.

Every item carries an exact quote and a citation that opens the cited text.

## 9. Backup and restore

`backup.ts` and `zip.ts` build a ZIP in the browser.

- Scope: full app, one workspace, or one document.
- A backup holds metadata, extracted text, chunks, embeddings, settings,
  findings and search history (full scope).
- Import validates the whole archive before changing data, shows a plan and
  asks for confirmation.
- Duplicate ids: keep current, import as copy (new ids, citations remapped),
  or replace.
- Restore runs in one IndexedDB transaction and rolls back on failure.

## 10. Analytics

`analytics.ts` computes counts and measures from real stored data: workspaces,
documents, chunks, embeddings, storage bytes, processing success and failure
rates, embedding coverage, chunk sizes, embedding timings, and search activity
(searches per day, top queries, frequent topics). Events are stored in
`localStorage` (`localrag.analytics`, capped at 500). The page exports all
numbers as CSV or JSON. Nothing is sent out.

## 11. Workers

Two Web Workers exist.

- `embedding.worker.ts` — runs `Xenova/all-MiniLM-L6-v2` (384 dimensions).
  Backends: WebGPU or WASM. Automatic fallback, retry, timeout, cancel.
- `answer.worker.ts` — runs `onnx-community/Qwen2.5-0.5B-Instruct`.
  Backends: WebGPU or WASM.

Workers are created on demand. If `Worker` is not available, the app shows a
message and keeps keyword search and saved documents working.

## 12. PWA and offline

- `sw-template.js` is filled by the Vite plugin with a build version and two
  file lists: precache (app shell, styles, icons, page chunks) and runtime
  (heavy optional files).
- The service worker caches the app shell during install. Heavy files (model
  workers, PDF reader, ONNX runtime, WASM) are cached on first use.
- Navigation requests return the cached app shell so deep links work offline.
- `vercel.json` sets no-cache for `sw.js`, `index.html`, `theme-init.js` and
  the manifest, and one-year immutable cache for hashed assets.

## 13. Security

- Content Security Policy is injected into the built HTML. Scripts and workers
  come from the site, WASM is allowed, and model downloads may go to
  `huggingface.co` and its download hosts.
- `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` are set.
- No user data is sent to any server.

## 14. Build output

- Pages load on demand. Main script about 96 kB gzipped, CSS about 12 kB.
- Heavy optional files (about 27 MB ONNX runtime) are not precached.
- Typecheck: `tsc` for app, node and test configs.
- Tests: Vitest (unit) and Playwright (Chrome, Edge, Firefox).