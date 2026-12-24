# LocalRAG

LocalRAG is a local document workspace that runs in the browser. You add PDF, TXT and Markdown files, extract text, search by keywords or meaning, summarize and compare documents, and generate answers with citations. Documents, text, chunks, embeddings, search history and saved findings stay in this browser. There is no backend, no account and no analytics.

## Screenshots

| Page | Preview |
| --- | --- |
| Dashboard | ![Dashboard](docs/screenshots/dashboard.png) |
| Documents | ![Documents](docs/screenshots/documents.png) |
| Search | ![Search](docs/screenshots/search.png) |
| Insights | ![Insights](docs/screenshots/insights.png) |
| Analytics | ![Analytics](docs/screenshots/analytics.png) |
| Backup & restore | ![Backup & restore](docs/screenshots/backup.png) |
| Settings | ![Settings](docs/screenshots/settings.png) |

All screenshots are from the production build running locally with no data loaded.

## Features

- Workspaces that group related documents.
- Upload of PDF, TXT and Markdown files, up to 25 MB per file. Files with no text or an unsupported type are rejected.
- Text extraction and chunking with progress, cancel and reprocess controls.
- Local embeddings with `all-MiniLM-L6-v2` in a Web Worker. The model is optional. Without embeddings, keyword search still works.
- Hybrid search that combines BM25 keyword ranking and cosine similarity with Reciprocal Rank Fusion (RRF).
- Search filters for workspace, document, file type and date, plus sorting and load more. Tick several documents to search them together as one scope.
- Answers built from the top chunks, with clickable citations that open the cited text. An optional local `Qwen2.5-0.5B-Instruct` model can write answers; when it is not available, LocalRAG quotes the source text.
- Insights page with a document summary, important topics, keywords and key information. Each item has an exact quote and a citation that opens the cited text. The quoted summary needs no model.
- Optional local AI summary with the `Qwen2.5-0.5B-Instruct` model. LocalRAG checks every generated sentence against the cited document text and drops sentences that are not supported. If no sentence can be verified, it falls back to the quoted summary with a note.
- Document comparison that finds shared topics, similar passages, sentences with different values and points that appear in only one document. It reuses saved text and saved chunk embeddings when both documents have them. Every result quotes both documents.
- Saved findings in this browser. You can save a summary, key information, a keyword or a comparison, then open the Saved findings page to read, open citations, delete single findings or clear all findings. Findings without a citation are not saved.
- Backup & restore page. Download a ZIP backup of all data, one workspace or one document. A backup holds workspace and document details, extracted text, chunks, embeddings and, for a full backup, settings, saved findings and search history. Import checks the complete archive before it changes data, shows the plan, asks for confirmation and handles duplicate ids: keep current items, import copies with new ids or replace current items. Export and import show progress, support cancel and stop with clear errors. Backup files stay on the device and are not uploaded.
- Analytics page with charts made from real local data: workspace, document, chunk and embedding counts; processing success and failure rates with reasons; embedding coverage for each document; measured storage usage; chunk size and embedding timings; and local search activity with searches per day, top queries and frequent topics. The page also exports all numbers as CSV or JSON. Searches, document processing and embedding runs add a small event to localStorage (`localrag.analytics`, capped at 500 events). Nothing is sent to a server.
- Document preview, rename, single delete, bulk delete, duplicate suggestions and storage usage reports.
- Settings for theme, default workspace, local data removal, model download status and recovery backups of damaged saved data.
- Progressive Web App support. The app shell and pages are cached for offline use. Heavy optional files are cached on first use.

## Privacy

- Files are read and processed in the browser. Document text is not sent to a server.
- The app has no backend and makes no network requests except optional model downloads from `huggingface.co` (and its download hosts).
- Document content is stored in IndexedDB. Metadata, search history and saved findings are stored in localStorage under the `localrag.*` keys. Summaries and comparisons are built from saved text in the browser. No document text leaves the device.
- Model files are stored in the browser Cache Storage cache `transformers-cache`.
- Saved data is not encrypted. Other users of this device or browser extensions can read it. Browser site data removal can delete it.

## Requirements

- Node.js 20 or newer.
- A modern browser with IndexedDB and Web Workers. Offline app files need the Service Worker API and Cache Storage. Storage protection needs the Storage API. The automated browser tests run in Chrome, Edge and Firefox (headless Playwright).

## Accessibility and browser support

- All pages work with a keyboard. The first Tab stop is a "Skip to content" link. Controls, dialogs and navigation have a visible focus indicator.
- Dialogs and the mobile navigation drawer keep focus inside while they are open. They close with Escape and return focus to the control that opened them.
- Controls have labels and accessible names. Icon-only buttons have accessible names. Source and citation buttons include the action in the accessible name.
- Text is at least 12 px. The light and dark themes meet WCAG AA color contrast for text in the automated audit.
- Layouts are checked at 390 px, 768 px, 1280 px and 1440 px wide. Wide tables scroll inside their own container on small screens.
- When a browser feature is not available, the app shows a clear message and keeps the other features working:
  - No Service Worker or Cache Storage: Settings says offline app files are not supported. The offline banner says the app cannot open without the internet.
  - No Storage API: Settings says storage protection is not offered. Documents says the browser storage estimate is not available.
  - No IndexedDB: Analytics, document preview, citations and document processing say that local document storage is not supported.
  - Blocked localStorage: saving data shows a message that the latest changes could not be saved in this browser.
  - No Web Workers: search and answers show a message that background workers are not supported. Keyword search and saved documents still work.

## Run locally

```bash
cd frontend
npm install
npm run dev
```

Vite prints the local address. Open it in the browser.

To make and preview a production build:

```bash
cd frontend
npm run build
npm run preview -- --host 127.0.0.1 --port 4173
```

## Tests and checks

Run these commands in `frontend/`:

```bash
npm run typecheck   # TypeScript checks for the app, config and tests
npm test            # Unit tests (Vitest)
npm run test:e2e    # Build, then Playwright tests in Chrome, Edge and Firefox
```

What the tests cover:

- Unit tests use `fake-indexeddb` and injected fake embedding workers. They cover file helpers, chunking, text extraction, duplicate detection, embeddings (client protocol, retries, timeout, cancel, batching, persistence, unsupported Web Workers), BM25 and hybrid search, filters, highlighting, citations and answer grounding, localStorage/IndexedDB storage, search history, storage errors and usage, and model cache status.
- Insight tests use real fixture documents (`tests/fixtures/api-guide.txt`, `billing-policy.md`, `security-overview.md`). They process the files with the real extractor, chunker and IndexedDB storage, then check summaries, topics, keywords, key facts, comparison results, local AI summary grounding (fake generators with supported text, invented numbers, unsupported sentences, failures and cancel), multi-document keyword and hybrid search, and that every citation quote is an exact substring of its saved chunk. Findings tests cover sanitizing, deduplication, the size cap, damaged-data backups and clear-all labels.
- Backup tests use real fixture documents processed with the real extractor, chunker and IndexedDB storage. They cover ZIP round-trips, damaged ZIP files, full, workspace and document exports, text, chunks and embedding round-trips, rejection of incomplete backups, duplicate handling (skip, copy with new ids and citation remap, replace), restore into an empty browser, rollback on storage failure, cancellation, validation errors and progress events.
- Analytics tests use real fixture documents processed with the real extractor, chunker and IndexedDB storage, plus saved embeddings, search history and recorded activity events. They check document, workspace, chunk, embedding, storage, processing and search numbers against the actual stored data and events, including valid embedding coverage, success and failure rates, day buckets, top queries and topics, timing averages, the event size cap, damaged-data backups and CSV/JSON exports.
- End-to-end tests cover empty states, workspace CRUD, upload of valid and invalid files, multiple files, a file larger than 1 MB, duplicate detection, preview, rename, keyword search, citations and document viewer, search history, single and bulk delete, workspace delete with documents, settings, theme persistence, damaged-data recovery, clear all data, mobile layout at 390 px, and offline app shell loading in Chrome, Edge and Firefox. The insight end-to-end test uploads the same fixture documents, analyzes and compares them, opens citations, saves, revisits and deletes findings, and searches two selected documents together.
- Accessibility tests use `axe-core` (test-only dev dependency) for automated WCAG A/AA checks on all pages in light and dark themes, plus a check that visible text is at least 12 px. They also check full keyboard traversal and visible focus indicators on every page, dialog and mobile drawer focus behavior, and horizontal overflow at 390 px, 768 px, 1280 px and 1440 px. Compatibility tests stub missing browser features (Service Worker, Cache Storage, Storage API, IndexedDB, blocked localStorage and Web Workers) and check the fallback messages.
- End-to-end tests block all external network requests. This makes embeddings fail on purpose, so these tests check that documents still save and keyword search still works. They do not download real models, so the local AI summary path is checked only in unit tests with fake generators.
- Production build tests open every page and check for console errors, uncaught errors, failed requests and error responses. They also check that internal links point to known pages, that the manifest, icons, theme script and service worker load, that the service worker precache holds the app shell and current build files but not the large WASM file, that the first visit, reload, deep-route reload and offline use work, and that `vercel.json` has correct routes, cache headers and manifest type.

## Project layout

```text
.
├── README.md
├── vercel.json
└── frontend/
    ├── public/                 # Manifest, icons, theme initialization script
    ├── src/
    │   ├── components/         # UI, layout, document, workspace and search components
    │   ├── context/            # App state and browser storage sync
    │   ├── lib/                # Extraction, chunking, BM25, search, answers, storage, PWA
    │   ├── pages/              # Dashboard, Workspaces, Documents, Search, Insights, Saved findings, Analytics, Benchmark, Backup & restore, Settings
    │   ├── workers/            # Embedding and answer model workers
    │   ├── App.tsx             # Routes; pages load on demand
    │   └── main.tsx            # App startup, theme and PWA initialization
    ├── sw-template.js          # Service worker template
    ├── tests/unit/             # Vitest tests
    ├── tests/fixtures/         # Real sample documents used by insight tests
    ├── e2e/                    # Playwright tests
    └── vite.config.ts          # Build, CSP injection and service worker generation
```

Storage details:

- localStorage: `localrag.workspaces`, `localrag.documents`, `localrag.settings`, `localrag.searchHistory`, `localrag.findings`, `localrag.analytics`, `localrag.theme`, and `.backup` copies of damaged data.
- IndexedDB database `localrag` (version 2): stores `documentText`, `documentChunks` and `chunkEmbeddings`.
- Cache Storage: `localrag-precache-<version>` for app files and `transformers-cache` for model files.

Build behavior:

- The content security policy is added to the built HTML. It allows scripts and workers from the site, WASM, and model downloads from Hugging Face.
- The service worker precaches the app shell, styles, icons and page chunks. Large optional files (model workers, PDF reader and ONNX runtime) are not precached. They are cached when first used, so the first app load and install stay small.

## Future improvements

- Safari and mobile browser testing on real devices.
- Manual screen-reader testing with NVDA, JAWS and VoiceOver.
- Optional encryption for stored data and backup files.
- Support for more file types and scanned PDFs (OCR).
- Larger or additional local models behind the same worker interface.
- Cross-document duplicate merging and conflict resolution.
- Compression for backup ZIP files.

## Limitations

- Everything runs in the browser. Very large or many documents can hit browser memory or storage limits.
- PDF support reads text only. Scanned image PDFs and password-protected PDFs are not supported.
- The original uploaded file is not stored. Preview and reprocess use the saved extracted text.
- Semantic search, local AI answers and local AI summaries need one-time model downloads from Hugging Face. With no download, keyword search, quoted answers and quoted summaries still work.
- Summaries, topics, keywords, key facts and comparisons use extractive methods over saved text. They select and rank existing sentences and terms; they do not add facts from outside the documents. A small local model (Qwen2.5-0.5B) can write summary sentences, but only sentences checked against the cited text are kept.
- Comparison finds value differences only when two sentences have similar wording and different numbers. It does not parse units or infer values that are not written in the text. Meaning similarity needs saved embeddings for both documents; without them, comparison uses shared words only and says so.
- Saved findings store citation metadata and quotes, not the full document. If a document is deleted or reprocessed, an old finding keeps its saved quote, but the citation dialog can no longer open the original page text.
- Multi-document search applies to keyword and meaning search in one browser. It does not merge duplicate documents or resolve conflicts between them.
- Backup ZIP files are stored without compression and are not encrypted. Anyone who can open a backup file can read its text.
- A backup includes extracted text, chunks and embeddings, not the original uploaded file.
- During restore, saved findings and search history from a full backup are added when their id is not in this browser. They are not overwritten.
- Analytics activity keeps the latest 500 search, processing and embedding events in this browser. Older events are dropped. Search activity also includes saved search history entries that are not in the event list. Analytics events are not part of backup ZIP files.
- Processing and embedding timings only include runs that happened after this version was saved. Documents from older versions still count in document, chunk, embedding and storage measures, but they have no timing data.
- Browser storage is not encrypted and can be cleared by the browser or the user.
- Accessibility checks are automated (`axe-core`, keyboard traversal and responsive layout checks). A manual screen-reader test (NVDA, JAWS or VoiceOver) and real mobile device tests were not done.
- Browser compatibility checks use headless Chrome, Edge and Firefox through Playwright on Windows. Other operating systems and browsers such as Safari were not tested. Real model downloads, local AI answers and WebGPU were not tested in Firefox because the browser tests block external network requests.
- Cloud deployment was not run in this workspace. The root `vercel.json` holds the expected build settings for Vercel.

## Documentation

- `docs/ARCHITECTURE.md` — full architecture and data flow.
- `docs/SEARCH_AND_EMBEDDINGS.md` — search algorithms, embeddings and metrics.
- `docs/GITHUB_RELEASE.md` — repository description, topics and resume bullets.
- `docs/RELEASE_CHECKLIST.md` — final release and deployment checklist.

## Deploy to Vercel

1. Push this project to a Git provider.
2. Import the repository in Vercel.
3. Keep the repository root as the project root. The root `vercel.json` sets:
   - install command: `cd frontend && npm ci`
   - build command: `cd frontend && npm run build`
   - output directory: `frontend/dist`
4. Vercel rewrites app routes to `index.html`, keeps static files, and sets long cache headers for hashed assets. The service worker and `index.html` are not cached by the CDN.

The app is fully static after the build. No server, database or environment variables are needed.

Production build notes:

- Pages load on demand. The first screen loads one main script of about 96 kB compressed and one style file of about 12 kB compressed.
- The PDF reader, PDF worker, model workers and ONNX runtime (about 27 MB) are not part of the first load and are not in the service worker precache. They load and are cached only when a feature needs them.
- `vercel.json` sends the right content type and no-cache headers for `manifest.webmanifest`, `sw.js` and `theme-init.js`, keeps hashed assets under `/assets/` cached for one year, and rewrites app routes to `/index.html` without catching static files.
