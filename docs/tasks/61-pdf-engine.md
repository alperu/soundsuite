# Task 61 — One PDF engine that cannot fail silently

**Date:** 2026-12-14 · **Status:** 61-01 done (smoke test in the image build, Jest import guard); 61-02 spike done — `pdfium` replaces `pdfdown` but not `pdfjs`, see [findings](61-02-findings.md); 61-03 step 1 done (PDFium replaces pdfdown); 61-04 proposed.

No case names, cause numbers, file names or document IDs appear in this document.

## What happened (2026-12-14)

A full re-index on the Docker server (basws42) brought out four faults that had been
there, unseen, since the image was first built. Each one failed with no error the
operator could see, and the pipeline fell through to the next step:

| Fault | Effect | Fix |
|---|---|---|
| `pdfdown` sizes its Rust `rayon` pool to every CPU it can see; the container had no CPU limit on a 112-CPU host | One re-index filled every core; the host stopped answering and crashed twice | `RAYON_NUM_THREADS` default (`src/lib/runtime/native-threads.ts`), container CPU and memory caps, Docker-wide cap (`processors=48` in `.wslconfig`) — commits `d7d6cb45`, `09b6b902` |
| The image had no `pdftoppm` | Page rendering for OCR fell back to `pdfjs` | `poppler-utils` in the runtime stage — `6380bd70` |
| Output file tracing dropped `pdfjs-dist/build/pdf.worker.mjs` | Every `pdfjs` call failed: "Setting up fake worker failed" | Copy the whole `pdfjs-dist` package — `6380bd70` |
| Four server modules loaded the main `pdfjs` build, which calls `Promise.try` (Node 24+); the image runs Node 22. Local runs use a newer Node, so it worked there | Text that only `pdfjs` can read came out empty | Load `pdfjs-dist/legacy/build/pdf.mjs` — `f41ed10c` |

Why nobody saw it earlier: re-indexing restores text from `PageCache` when it exists, so the
server reused text extracted on a machine where `pdfjs` worked. `clear-index` deletes
`PageCache`; the first full re-index with it forced a fresh read inside the image.

What the operator saw: documents in ERROR ("Indexing produced no vectors"), and — worse —
documents marked INDEXED with 1 chunk where the previous index had hundreds. The
no-vectors check catches only zero.

Also found: docker compose v2.2.3 on basws42 ignores a service-level `cpus:`; use
`cpu_period` / `cpu_quota`.

## Tasks

### 61-01 — Build-time PDF smoke test (in progress)

The image build passed while text reading was broken. Add a check that runs **inside the
built runtime image** and fails the build when:

1. `pdfjs` (the same import the server uses) cannot read text from a synthetic PDF;
2. `pdftoppm` cannot render page 1 of it;
3. `pdfdown` cannot read it.

The fixture is generated (no real document): a one-page PDF with a known sentence.
Success: break any one of the three (for example, delete `pdf.worker.mjs`) and the build fails.

### 61-02 — Spike: `@hyzyla/pdfium` as the server PDF engine (in progress)

Candidate: [`@hyzyla/pdfium`](https://github.com/hyzyla/pdfium) — PDFium compiled to
WebAssembly. MIT wrapper, permissive engine, Node 22+, no native build, no worker, no DOM
stand-ins. Gives page text, per-character boxes and font size (the RR line-number layout
needs this), page bitmaps (encode with `sharp`) and embedded images.

Rejected:

- `mupdf` (MuPDF.js) — AGPL-3.0; conflicts with the Polyform Noncommercial license unless a
  commercial license is bought.
- `unpdf` — `pdfjs` underneath; v2+ needs Node 24, rendering needs a canvas package. Same
  class of fault.

Keep Poppler (`pdftoppm`, a separate process) as the fallback renderer.

Compare, inside the container, `pdfium` vs `pdfjs` (legacy) vs `pdfdown` on a small set of
hard real files: a reporter's record that `pdfdown` reads as empty, a scanned volume, and the
largest document (1,500+ pages). Measure per file: pages with text, characters, time, peak
memory, render time for one page. Real output stays in the scratchpad; only aggregate numbers
go in [61-02-findings.md](61-02-findings.md).

Pass: `pdfium` reads at least as many pages with text as `pdfjs` on every file, renders
pages, and stays inside the container memory cap on the largest file. Risk to measure:
WebAssembly is single-threaded with a 4 GB memory ceiling.

### 61-03 — Migrate to one engine (step 1 done)

**Step 1 (done): PDFium replaces pdfdown.** `@hyzyla/pdfium` 3.0.1 (MIT, Google's PDFium as
WebAssembly) now does first-pass text, embedded images, page counts and the image-page list.
- PDFium calls are synchronous, so they run on a pool of `worker_threads`
  (`src/lib/pdfium/pool.ts`, worker `native-workers/pdfium-worker.mjs`). The pool size is
  `PDFIUM_THREADS`, or a quarter of the CPUs (1 to 4). Each job opens, uses and closes the
  document, so WASM memory is freed after every call.
- `PdfiumDocument` (`src/lib/ingestion/pdfium-document.ts`) has the four methods the parser
  used from `PdfDown`, so the parser's caching and fallbacks are unchanged.
- `pdfjs` (legacy build) stays as the text fallback. A page with fewer than 20 characters
  from PDFium is re-read with pdfjs, and the parser keeps whichever engine read more text
  (document E in the findings).
- The worker file and the package sit outside the Next.js bundle. The Dockerfile copies
  both, and `scripts/pdf-smoke.mjs` runs the real worker (text and render) during the build.
- Tests: `src/lib/pdfium/__tests__/pdfium-document.test.ts` runs real PDFium on generated PDFs.
- Production check (2026-12-15, deployed image, the worker plus the parser's fallback rule, six
  documents that failed or lost text before):

  | Doc | Pages | PDFium pages with text | After pdfjs fallback | PDFium time |
  |---|---|---|---|---|
  | A | 8 | 8 | 8 | 0.19 s |
  | B | 31 | 31 | 31 | 0.26 s |
  | C | 49 | 49 | 49 | 0.31 s |
  | D | 20 | 1 | 20 | 0.20 s |
  | E | 179 | 1 | 179 | 0.44 s |
  | F | 198 | 1 | 198 | 0.50 s |

  pdfdown read 0 pages of A–C. PDFium reads only page 1 of D–F; the pdfjs fallback is what
  recovers them, so it must stay until a PDFium fix or a better rule replaces it. Page render
  worked on all six. Ingestion on the new image, from the deploy to this check, logged 0 "no vectors" errors.

**Step 2 (proposed):** one `PdfEngine` interface (text, chars with boxes, render, images,
metadata) with PDFium as the main implementation and Poppler as the render fallback. Remove
`pdfdown` from `package.json` once step 1 has run in production. Each fallback logs at WARN
with a counter that the dashboard shows, so a fallback that fires on every page is visible.

### 61-04 — Re-index safety (proposed)

1. Re-embedding for a model change should reuse `PageCache` text, not delete it; keep
   `clear-index` for a real re-parse.
2. After indexing, compare chunk count with the previous index (or with pages that have
   text) and flag a large drop, not only zero.
3. Back up the vector table before a full rebuild and keep it until the rebuild is verified.

### 61-05 — Open: `pdfjs` fails in the app on one document but not standalone

On the fixed build, one 179-page document failed in the layout-aware RR path with
"Invalid page request." and in the regular `pdfjs` fallback (logged as `Error: [object Object]`,
because pdfjs errors from the fake worker are not `Error` instances). The same file, read with
the app's exact `getDocument` options inside the same container, gives text on all 179 pages,
alone and three at a time. It ran right after a container start with four other documents.
Next: log `err.message` / `err.name` for non-`Error` throws, then catch it again.

