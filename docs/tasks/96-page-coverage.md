# Say how many pages have no searchable text

**Status:** Items 1 to 7 done (2026-12-24, not deployed). Item 8 is open · **Effort:** M · **Priority:** P0 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md), recommendation 4
**Depends on:** nothing. Extends [`23-corpus-status-and-denominators.md`](./23-corpus-status-and-denominators.md)

Counts, field names and code citations only. No case data.

## Problem

INDEXED means that at least one vector was written. A 200-page document with 40 unread pages looks the same as
a complete one. `corpus_status` counts documents. The absence sentence can say "spanning all documents" while
pages in them have no text.

The field report calls this its most important finding.

## What we have

| Fact | Where |
|---|---|
| What INDEXED needs | `src/lib/ingestion/ingestion-pipeline.ts:1412-1423` |
| `corpus_status` has no page figure except documents with no page count | `src/lib/mcp/tools/corpus-status.ts:67-100` |
| The list of indexed pages is already built, then thrown away | `src/lib/ingestion/partial-detection.ts:91-105`, `:160` |
| Blank and image-only pages are already known | `partial-detection.ts:113-142` |
| The shared count has a 60-second cache and no page field | `src/lib/mcp/corpus-denominator.ts:33`, `:35-61` |
| `PageScore.chunkCount` is wrong on 737 local pages | written only at `ingestion-pipeline.ts:1313-1314` and in the readiness backfill |

The page read took about 50 to 180 ms on the local copy.

## Approach

Take "this page has a chunk" from LanceDB. Use `PageCache` and `PageScore` only to explain a gap. Compute it once,
in `corpus-denominator.ts`, and use it everywhere.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Return for each document: `pagesTotal`, `pagesWithChunk`, `pagesNoText` (known blank or image-only) and `pagesUnexplained`. | ✅ `getDocumentPages` and `getPageFigures` in `src/lib/mcp/corpus-denominator.ts`. Documents with no page count are named in `documentsWithoutPageCount`. |
| 2 | Show totals and totals for each case in `corpus_status`. Put page lists behind an option, with a limit. Raise the version number. | ✅ `pages`, `cases[].pages`, and `includePageLists` (100 documents, 200 pages of each kind). Version 2. |
| 3 | Add one phrase to the absence sentence: "P of T pages in those documents have no searchable text". | ✅ At the end of the sentence. After a corpus-wide figure it says "the N documents of this case", because "those" would name the wrong ones. |
| 4 | Carry the same figures in [task 24](./24-completeness-object.md), with or without rows. | ✅ `completeness.pages`. |
| 5 | If LanceDB cannot be read, return `null` and a reason. Never 0. | ✅ `pagesUnavailableReason`. |
| 6 | Refresh `PageScore` after a page repair. | ✅ `refreshPageScores`, called by the `reindex-pages` route. The function has tests. The call in the route has none, and it was not run on a real repair. |
| 7 | Count `FIXING_PARTIAL` documents as indexed, as `src/lib/document-status.ts:65-72` asks. Use `hasLiveChunks()` in `corpus-status.ts:173`, `:201` and `corpus-denominator.ts:117`. | ✅ |
| 8 | Second step: `pagesLowText`. Pages with a chunk, a large image, and little indexed text. Leave the added line out of the length. Set the limit from a sample checked by eye. | ☐ Needs a person to check the sample. |

Local copy: 92 indexed documents, 8,307 pages, 8,297 with a chunk, 6 with no text, 4 unexplained. The page read
took 97 ms. The figures stay in memory for 60 seconds, like the other counts.

## Risks

- **Item 1 alone would probably miss the report's pages.** They have chunks, but not all their text. Item 8 is
  the closer signal.
- `pagesLowText` is a suspicion, not a fault. A page that only says "Exhibit A" is short and complete.
- Blank and image-only pages were still not searched. "Nothing to repair" does not mean "searched".
- Two traps in `partial-detection.ts`: it returns early when no document has a gap (`:110`), and it marks every
  document partial when the table is missing (`:85-89`).

## Acceptance

| Check | Expected | Today |
|---|---|---|
| A 5-page document: chunks on pages 1, 2 and 4, page 3 marked blank | 5 total, 3 with a chunk, 1 with no text, 1 unexplained | Passes |
| All documents indexed, 2 of 50 pages without a chunk | The absence sentence names both numbers | Passes |
| The table cannot be read | `null` and a reason | Passes |
| One INDEXED and one FIXING_PARTIAL document | 2 indexed, in both tools | Passes |
| Repair a page that had no chunk | Its `PageScore` shows chunks | Passes for the function; the route was not run |

After it ships, run `corpus_status` on the served store. That gives the first real page figure for it.

## Out of scope

- OCR results for each page. They are not stored yet ([task 97](./97-ocr-outcome-per-page.md)).
