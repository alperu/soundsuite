# Do not replace good OCR text with a thin text layer

**Status:** Proposed · **Effort:** S · **Priority:** P1 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md)
**Depends on:** nothing

Counts, field names and code citations only. No case data.

## Problem

Page OCR can read a scanned page well, and the text can still be lost:

1. OCR succeeds. The page's character count goes up.
2. The next stage sees the high count and treats the page as a normal digital page.
3. It takes blocks from the PDF text layer, which holds only a stamp or a caption.
4. The chunker uses the blocks and ignores the OCR text.

A second OCR of the figure often saves the page. When that comes back empty, the text is gone.

## What we have

| Fact | Where |
|---|---|
| After OCR, the character count becomes the OCR length | `src/lib/ingestion/ingestion-pipeline.ts:1937-1938` |
| The next stage looks at the count, not at where the text came from | `src/lib/ingestion/structure-producer.ts:111` |
| It replaces the blocks | `src/lib/ingestion/structure-producer.ts:147` |
| The chunker uses blocks when a page has them | `src/lib/ingestion/structured-chunker.ts:92`, `:250` |

Local copy: of 890 OCR pages rebuilt this way, 91 lost half or more of their OCR text, and 26 lost 90% or more.
These are samples of text. Nobody compared them with the page images.

## Approach

If the page text came from OCR, and the blocks hold clearly less text, keep the OCR text.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Compare the length of the blocks with the length of the OCR text before replacing. Set the limit from a sample. | ☐ |
| 2 | Log each page where the OCR text was kept. | ☐ |
| 3 | Look at some of the 91 pages by eye, outside the repo, before you plan a re-index. | ☐ |

## Risks

- Pages with real tables gain from the blocks. Do not always prefer OCR.
- Do not index both. The same words would then match twice.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| A synthetic page: 700 characters of OCR text, one stamp in the text layer, figure OCR empty | A phrase from the OCR text is in a chunk | Fails |
| The same page, figure OCR works | The phrase is there once | Passes; must stay so |
| A digital page with a table | Same chunks as today | Passes; must stay so |

## Out of scope

- Choosing when to run OCR. See [task 97](./97-ocr-outcome-per-page.md).
