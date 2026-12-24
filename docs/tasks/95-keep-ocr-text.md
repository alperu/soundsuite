# Do not replace good OCR text with a thin text layer

**Status:** Partly done (2026-12-24): items 1 and 2 done, 3 open. Not deployed · **Effort:** S · **Priority:** P1 · **Created:** 2026-12-24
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

The line numbers are from before the change.

**The sample for the limit:** 1,117 OCR pages in 93 documents. The table counts pages by the length of their indexed
block text, as a share of the OCR text.

| Share | Under 0.3 | 0.3 to 0.6 | 0.6 to 0.7 | 0.7 and more |
|---|---|---|---|---|
| Pages | 31 | 7 | 8 | 1,071 |

There is a gap, so the limit is 0.5. The count includes text that only the chunker's page fallback indexes. Without
that, the rule would replace figure text that is searchable today.

## Approach

If the page text came from OCR, and the blocks hold clearly less text, keep the OCR text.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Compare the length of the blocks with the length of the OCR text before replacing. Set the limit from a sample. | ✅ Under half, the page keeps its OCR text. |
| 2 | Log each page where the OCR text was kept. | ✅ Page number and lengths, no text. |
| 3 | Look at some of the 91 pages by eye, outside the repo, before you plan a re-index. | ☐ The PDF files are not on the machine. |

## Result on stored page blocks

Read-only, on the same 1,117 OCR pages and 6,561 digital pages:

| Check | Result |
|---|---|
| Digital pages that changed | 0 |
| Page numbers that changed | 0 |
| OCR pages that changed | 35 |
| OCR words of those pages that are in a chunk | 6,633 of 11,368 before, 11,367 after |
| Distinct words of those pages that left the index | 0 of 776 |

A block leaves the page only when the OCR text has every word of it. Text that only the page fallback had indexed, such
as a page header, becomes a paragraph on these pages.

**Not covered:** 26 pages have blocks about as long as the OCR text but with other words. On 23 of them the detector for
garbled text flags the blocks. The rule looks at length only, so these pages still lose their OCR text.

## Risks

- Pages with real tables gain from the blocks. Do not always prefer OCR.
- Do not index both. The same words would then match twice.

## Acceptance

| Check | Expected | Before |
|---|---|---|
| A synthetic page: 700 characters of OCR text, one stamp in the text layer, figure OCR empty | A phrase from the OCR text is in a chunk | Fails |
| The same page, figure OCR works | The phrase is there once | Passes; must stay so |
| A digital page with a table | Same chunks as today | Passes; must stay so |

All rows pass now: `src/lib/ingestion/__tests__/structure-producer.test.ts`.

## Out of scope

- Choosing when to run OCR. See [task 97](./97-ocr-outcome-per-page.md).
