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

## Reading

- `pdfdown` read **nothing** from three of the four documents, and was the slowest on the
  large one. These are the documents that indexed with no vectors on 2026-12-14.
- `pdfium` found text on every page `pdfjs` did, on all four documents, 2.2–2.6× faster than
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

## Verdict

Pass on the 61-02 criteria for text and rendering. Proceed to 61-03 after the three checks
above.
