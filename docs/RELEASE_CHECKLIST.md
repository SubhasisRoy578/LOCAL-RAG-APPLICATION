# Final Release Checklist

## 1. Code and docs

- [ ] `README.md` is complete: features, privacy, requirements, accessibility,
      run locally, tests, project layout, limitations, deploy steps.
- [ ] `docs/ARCHITECTURE.md` matches the code.
- [ ] `docs/SEARCH_AND_EMBEDDINGS.md` matches constants in code.
- [ ] `docs/GITHUB_RELEASE.md` prepared.
- [ ] No API keys, tokens or private data in the repo.
- [ ] `.gitignore` ignores `node_modules`, `dist`, test output.

## 2. Quality checks (run in `frontend/`)

- [ ] `npm run typecheck` passes (app, node and test configs).
- [ ] `npm test` passes (Vitest unit tests).
- [ ] `npm run build` passes with no warnings.
- [ ] `npm run test:e2e` passes in Chrome, Edge and Firefox (build + Playwright).

## 3. Build output checks

- [ ] Main script and CSS sizes are acceptable (about 96 kB and 12 kB gzipped).
- [ ] Heavy files (PDF reader, model workers, ONNX runtime) are not in the
      precache list.
- [ ] `dist/sw.js` exists and contains the build version and precache list.
- [ ] `dist/index.html` contains the Content Security Policy meta tag.
- [ ] Icons (192, 512, maskable, apple-touch) are present and correct sizes.
- [ ] `manifest.webmanifest` parses and lists the icons.

## 4. Deployment (Vercel)

- [ ] Repository pushed to a Git provider.
- [ ] Project imported in Vercel with root as project root.
- [ ] `vercel.json` settings applied:
      - install: `cd frontend && npm ci`
      - build: `cd frontend && npm run build`
      - output: `frontend/dist`
- [ ] Live URL checked:
      - `/documents` reloads without 404.
      - `/manifest.webmanifest` returns `application/manifest+json`.
      - `/sw.js` returns no-cache headers.
      - Hashed assets under `/assets/` return one-year immutable cache.
- [ ] Offline use verified on the live URL: first visit, reload, deep route
      reload, then offline.

## 5. Remaining blockers in this workspace

- Vercel deployment was not run because no credentials are available on this
  machine. Run `npx vercel login` or pass `--token`, then `npx vercel --prod`
  from the project root.
- Node 20 is installed; Vercel CLI 69 warns about Node 22 but runs.
- Real model downloads, local AI answers and WebGPU were not tested because
  browser tests block external network requests. Test these manually after
  deploy.

## 6. Manual tests after deploy

- [ ] Upload a PDF and a TXT file; confirm text extraction and chunks.
- [ ] Run keyword search and confirm citations open.
- [ ] Download embeddings and run semantic and hybrid search.
- [ ] Generate a local answer and a local summary; confirm grounding.
- [ ] Compare two documents.
- [ ] Create a backup ZIP and restore it in a fresh browser profile.
- [ ] Check the Analytics page numbers against stored data.
- [ ] Test keyboard navigation and the mobile layout at 390 px.
- [ ] Test offline: disable network and reload a deep route.

## 7. Status

- Code, tests and production build: passed in this workspace.
- Live deployment: not done (needs Vercel login or token).
- Remaining tasks: deploy, then run the manual tests above.