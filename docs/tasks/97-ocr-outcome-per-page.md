# Record what OCR did on each page

**Status:** Partly done (2026-12-24): items 2 and 4 done, 1 in part, 3, 5 and 6 open. Not deployed · **Effort:** M · **Priority:** P2 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md)
**Depends on:** nothing. Feeds [`96-page-coverage.md`](./96-page-coverage.md)

Counts, field names and code citations only. No case data.

## Problem

When OCR gives an empty, short or rejected result, ingest carries on. The page keeps its old text, and the
document can still become INDEXED. Later, nobody can tell a blank page from a page whose OCR failed.

[Task 52](./52-partial-index-repair.md) taught the repair path the difference. Main ingest and the exhibit
extractor do not know it.

## What we have

| Fact | Where |
|---|---|
| Ingest keeps OCR text only from 100 characters up | `src/lib/ingestion/ingestion-pipeline.ts:1935-1964` |
| Repair keeps any text | `src/app/api/documents/[id]/reindex-pages/route.ts:283` |
| A rejected exhibit result is stored as empty text and not counted | `src/lib/ingestion/exhibit-extractor.ts:452-475` |
| Neither file reads the `rejected` or `salvaged` marks | search |
| Ingest draws the full page only when no image on it could be used | `ingestion-pipeline.ts:1829-1836` |
| A page with 50 or more characters of text layer is not sent to page OCR | `ingestion-pipeline.ts:1726`, `src/lib/db/config.ts:380` |

The line numbers are from before the change.

Local copy: 28 pages in 6 documents have a large image with no text from it at all.

## Approach

First record. Then use the record to retry.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Store one outcome for each page: ok, short, empty, rejected, salvaged, skipped or failed, with the reason and the lengths. No text. | ◐ `src/lib/ingestion/ocr-outcome.ts`. The log and `IngestionResult.ocrOutcomes` have it for each page that needed OCR. **Nothing stores it:** that needs a new column or table, and the user must approve the migration. |
| 2 | Count rejected exhibit OCR. | ✅ `ocrRejectedCount`, with a line in the log. |
| 3 | **Decision:** one rule for short OCR text, in ingest and repair. Today a short stamp or screenshot is lost in ingest and kept in repair. | ☐ The user decides. Both rules are unchanged. Ingest now records `short`. |
| 4 | Second step: when image OCR is empty or rejected, draw the full page and try once more. | ✅ Once. An error in the second try does not fail the document. |
| 5 | Second step: run OCR on a page when a large image has no figure text and no exhibit text after the structure stage. | ☐ The structure stage already runs OCR on such figures. A second pass on a digital page would index its text twice. First store the outcomes and count these pages. |
| 6 | Add the outcome counts to task 96. | ☐ Waits for the storage in item 1. |

## Risks

- Item 1 needs a new column or table. Follow the Prisma rules in `CLAUDE.md`: back up, and ask before any
  migration.
- Items 4 and 5 cost OCR time. Limit them to pages with no text. Item 4 runs on pages under the OCR limit
  (50 characters), because a page number or a stamp alone is not the text of the page.
- The outcome must last. Plain `PageCache` rows are deleted after a good ingest
  (`ingestion-pipeline.ts:370-386`).

## Acceptance

| Check | Expected | Before |
|---|---|---|
| A synthetic page whose image OCR is rejected | The outcome is `rejected`, with its reason | Fails |
| A rejected exhibit image | Counted | Fails: count is 0 |
| OCR returns 60 characters | Stored or dropped by one rule, and recorded | Fails |

The first two rows pass now: `page-ocr-outcomes.test.ts` and `exhibit-extractor.test.ts` in
`src/lib/ingestion/__tests__/`. In the third row the outcome is recorded; the one rule waits for item 3.

## Out of scope

- A cloud OCR fallback. Task 52 lists it.
