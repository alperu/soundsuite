# The chunker drops headings and figure text from pages that look indexed

**Status:** Partly done (2026-12-24): items 1 to 3 done, 4 to 6 open. Not deployed · **Effort:** M · **Priority:** P1 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md)
**Depends on:** nothing. Ship it before the next wave of [task 35](./35-bulk-promotion.md)

Counts, field names and code citations only. No case data.

## Problem

A page can have chunks and still miss part of its text. A search for that text finds nothing, and nothing
warns about it. [Task 49](./49-heading-only-pages-never-chunk.md) covers pages with no chunk at all. This is the
wider case.

## What we have

All in `src/lib/ingestion/structured-chunker.ts`:

| What is lost | Where |
|---|---|
| A heading that another heading follows, and a last heading | `:252-255` |
| The middle of figure text over 2,048 characters | `:274` |
| Figure text under 40 characters, or with few letters | `:272`, `:39-47` |
| Page headers, footers, page numbers, seals and signatures | `:282-287` |
| The rescue runs only when a page gave no chunk | `:315-330` |

The line numbers are from before the change.

Local copy: 3,956 of 14,021 headings are not in their page's chunks, on 1,532 pages. Of 120 long figures, 55
lost their middle. The heading count is an upper bound. As a control, only 2 of 24,261 paragraphs were lost.
A larger local store, measured later the same day: 8,465 of 25,278 headings, and 186 of 235 long figures.

## Approach

Keep a heading that no chunk has used. Split long figure text; do not cut it.

## Work

| # | Item | Status |
|---|---|---|
| 1 | When a new heading arrives before the old one was used, add the old one to the next chunk. | ✅ The heading goes in front of the next chunk. No split point moves. |
| 2 | At the end of a page, write an unused heading as its own chunk, with `blockType: 'heading'`. | ✅ Also when more than 400 characters of unused headings wait. |
| 3 | Split figure text over the limit into several chunks. | ✅ `splitLongText`. The page fallback uses it too. |
| 4 | **Decision:** the 40-character limit for figures. It keeps out noisy OCR. It also drops short real text. | ☐ The user decides. The limit is unchanged. |
| 5 | Check search ranking before and after, on a fixed set of questions. | ☐ Needs an embedding model. None answered on the machine. |
| 6 | Old documents need a re-index to gain the text. Plan it with [task 36](./36-reparse-pre-structure-documents.md). It needs the user's approval. | ☐ Nothing was re-indexed. |

## Result on stored page blocks

The old and the new chunker on the same 8,261 stored pages, read-only:

| Check | Result |
|---|---|
| Rows | 33,163 before, 34,334 after |
| Rows that lost text | 0 |
| Rows with another page number | 0 |
| Rows that only gained a heading | 4,262 |
| Headings not in their page's chunks | 8,465 before, 27 after. The 27 are over 192 characters, and the heading limit cuts their middle. |
| Long figures without their middle | 186 before, 8 after. In the 8, the sample falls on a split. |
| Reporter's record, transcript pages: 1,414 pages, 3,350 rows | 0 rows changed, 0 line ranges changed |
| All 21 reporter's records and 4 clerk's records: each old row that is still there, through the citation code | 0 of 16,991 citations changed |

Reporter's records also hold pages with normal blocks. They gain 42 rows, with the same citations as their page had.

## Risks

- `structure-backfill` chunks stored blocks again and matches the result with old rows. An old short row that
  would now gain a heading can fail to match. The route then skips it.

- More small chunks can hurt ranking. Item 1 adds the fewest.
- **Do not index page headers and footers by default.** They repeat on every page and would fill scans.

## Acceptance

| Check | Expected | Before |
|---|---|---|
| A page with heading A, heading B, then a paragraph | A is in a chunk | Fails |
| A page with a paragraph, then heading A | A is in a chunk | Fails |
| A 3,500-character figure | A phrase from its middle is in a chunk | Fails |
| A page with one heading, then a paragraph | Same chunks as today | Passes; must stay so |

All rows pass now: `src/lib/ingestion/__tests__/structured-chunker.test.ts`.

## Out of scope

- Proving the cause of the short phrase that the field report did not find. This is one candidate. See
  [the checks](./README.md#the-two-misses--candidate-causes).
