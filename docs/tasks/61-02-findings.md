# 61-02 findings — `@hyzyla/pdfium` vs `pdfjs` vs `pdfdown`

**Date:** 2026-12-14 · **Where:** a throwaway container from the production image on basws42
(Node 22, 4 CPUs, 8 GB), reading four real documents from the corpus. Script:
`engine.mjs` (one engine per process; prints counts only, no document text). Versions:
`@hyzyla/pdfium` 3.0.1, `pdfjs-dist` 5.4 (legacy build), `@d0paminedriven/pdfdown` 0.9.7.

"Pages with text" = pages with at least 20 characters. Times are full-document text
extraction; "render" is one page at scale 2 to a bitmap.

| Document | Engine | Pages with text | Characters | Time | Render p.1 | Peak RSS |
|---|---|---|---|---|---|---|
| A: reporter's record, 8 pages | pdfdown | **0** / 8 | 0 | 0.02 s | — | 69 MB |
| | pdfjs | 8 / 8 | 5,860 | 0.29 s | — | 103 MB |
| | **pdfium** | 8 / 8 | 6,673 | 0.13 s | 29 ms | 105 MB |
| B: reporter's record, 31 pages | pdfdown | **0** / 31 | 0 | 0.05 s | — | 74 MB |
| | pdfjs | 31 / 31 | 39,388 | 0.45 s | — | 108 MB |
| | **pdfium** | 31 / 31 | 42,570 | 0.24 s | 40 ms | 114 MB |
| C: 73-page filing | pdfdown | **0** / 73 | 0 | 0.01 s | — | 61 MB |
| | pdfjs | 73 / 73 | 77,378 | 0.67 s | — | 114 MB |
| | **pdfium** | 73 / 73 | 82,357 | 0.25 s | 38 ms | 114 MB |
| D: 1,521-page document | pdfdown | 1,085 / 1,521 | 1,723,584 | 25.5 s | — | 521 MB |
| | pdfjs | 1,123 / 1,521 | 1,618,606 | 11.1 s | — | 484 MB |
| | **pdfium** | 1,123 / 1,521 | 1,701,493 | 4.6 s | 56 ms | 686 MB |
| E: 179-page document | pdfdown | **0** / 179 | 14 | 0.03 s | — | 63 MB |
| | pdfjs | 179 / 179 | 179,820 | 1.4 s | — | 132 MB |
| | **pdfium** | **1** / 179 | 952 | 0.43 s | 29 ms | 157 MB |

## Reading

- `pdfdown` read **nothing** from three of the four documents, and was the slowest on the
  large one. These are the documents that indexed with no vectors on 2026-12-14.
- **Document E breaks the pass rule:** `pdfium` found text on 1 page of 179 where `pdfjs`
  found all 179. Not yet known why (likely fonts without a usable Unicode map, which
  `pdfjs` recovers from glyph names). So `pdfium` cannot replace `pdfjs` outright.
- On documents A–D, `pdfium` found text on every page `pdfjs` did, 2.2–2.6× faster than
  `pdfjs`, and it also renders pages (29–56 ms per page), so one engine covers text and OCR
  input. No worker file, no `Promise.try`, no DOM stand-ins, no native build.
- Character counts are not exactly comparable: `pdfium` adds generated spaces and line
  breaks between words and lines.
- Peak memory on the 1,521-page document was 686 MB, far under the 24 GB container cap and
  the 4 GB WebAssembly ceiling.

## Not yet tested (needed before 61-03)

1. A fully scanned, image-only document (all four had a text layer).
2. Text quality, not only counts: reading order, and rebuilding reporter's record line
   numbers from `getTextChars()` boxes, compared with the current `pdfjs` layout path.
3. Concurrency: five parsing workers in one process (WebAssembly is single-threaded per
   instance; measure one instance per worker vs a shared one).

4. Why `pdfium` misses the text of document E, and whether other documents share it — run
   all three engines over every indexed document and count pages where they disagree.

## Verdict

**Fail as a full replacement; pass as a replacement for `pdfdown`.** `pdfium` beat `pdfdown`
on every document and renders pages, but missed nearly all text on one document that `pdfjs`
reads in full. Revised plan for 61-03: `pdfium` as the fast first pass and the renderer
(replacing `pdfdown`), `pdfjs` legacy kept as the per-page text fallback whenever `pdfium`
returns little or no text, Poppler kept as the render fallback. Every fallback counted and
shown (see 61-03).
