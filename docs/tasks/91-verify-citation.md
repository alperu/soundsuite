# `verify_citation`: check a whole brief in one call

**Status:** Proposed — design **diagnosed, not verified** · **Effort:** M · **Priority:** P1 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md), recommendation 1
**Depends on:** [`83`](./83-search-the-current-table.md), [`85`](./85-scan-matches-added-text.md), [`88`](./88-where-clause-safety.md) item 5, [`90`](./90-shared-quote-and-page-text.md)

Counts, field names and code citations only. No case data. Examples are invented.

## Problem

The field job had 147 quotation fragments. No call takes a quotation, a document and a page and says whether
it is there. One scan for each is 147 calls. One big alternation overflows the client and hides phrases.

## What we have

| Fact | Where |
|---|---|
| Matching rules and page text, after task 90 | [task 90](./90-shared-quote-and-page-text.md) |
| Case scope checks | `src/lib/mcp/case-scope.ts:64` |
| The draft mark on a citation | `src/lib/search/context-builder.ts:39`, `:49` |
| A tool in category `search` runs with no LLM | `src/lib/mcp/tool-registry.ts:156-158` |
| The base class does not check objects inside a list | `src/lib/mcp/tools/base-tool.ts:186-201` |
| Line tolerance skips any number of 1 to 3 digits | `src/lib/mcp/tools/scan-for-pattern.ts:465` |

A rough prototype checked 147 sampled quotes against 14,323 chunks in about 1.3 seconds. The samples came
from stored page text, so a real brief will match less often.

## Approach

New tool, no LLM, both MCP profiles.

**Input:** `caseId?`, and `items: [{ id?, quote, documentId, page, caseId? }]`. A brief can cite records from
more than one case, so an item may name its own case.

**Method:** read the cited page and the pages next to it. Then read the case once for the quotes still open.

**Output for each item:** a verdict, a reason, and the pages where the quote was found.

| Verdict | Meaning | Reasons |
|---|---|---|
| `verified` | All words, in order, on the cited page | `exact`, `across-line-number`, `across-pages` |
| `near-match` | Equal only after punctuation or spacing is ignored, or a number was skipped. A person must look | `punctuation`, `skipped-number` |
| `found-elsewhere` | The cited page has text, and the quote is on another page | — |
| `not-matched` | The cited page has text, and the finished search found nothing | — |
| `cannot-check` | No answer is possible | `no-indexed-text`, `document-not-indexed`, `page-out-of-range`, `time-ran-out` |

`cannot-check` wins over a hit on another page. The other hit is still listed.

## Work

| # | Item | Status |
|---|---|---|
| 1 | The tool, its input checks and the five verdicts. Reject unknown keys inside each item. | ☐ |
| 2 | Accept a skipped number as `verified` only when it is 1 to 25, starts a line, and the page shows a run of such numbers. Judge the page, not the filing type: transcript pages also sit inside clerk's records. | ☐ |
| 3 | Return each document once in a table, with its label and draft mark. Rows point to it. Send no page text. | ☐ |
| 4 | List at most three other pages, with the total. Put the nearest page of the same document first. | ☐ |
| 5 | When time runs out, mark open items `cannot-check`. Never `not-matched`. | ☐ |
| 6 | Measure the final response with drafts and long labels. Then set the limit on items. | ☐ |
| 7 | Skip index rows that belong to no document. Log counts, never a quote. | ☐ |
| 8 | Second step: accept `{ record, volume, supplement }` instead of `documentId`. `supplement` carries its number. If more than one document fits, return the choices and do not pick. | ☐ |

## Risks

- **`not-matched` is weak.** It means "not matched in the indexed text", never "not in the record". Return the
  length of the page text beside it.
- **`verified` does not mean "filed".** Show the draft mark. Say so in the description.
- `page` is the PDF page. In a volume with an offset, a right citation can read `found-elsewhere`. Return
  `pageBasis: 'pdf'`.
- **The limit of 150 items is not settled.** The leanest rows gave 20 to 31 KB for 147 items. Fuller rows gave
  78 to 87 KB. The bridge also sends each result twice (`scripts/mcp-bridge/bridge.mjs:289-297`).
- No time limit or minimum quote length is set yet. Measure on the server first.

## Acceptance

The tool does not exist, so every row fails today.

| Check | Expected |
|---|---|
| One synthetic item for each verdict and reason | The right verdict |
| The quote is only in the added summary line | Not `verified` |
| "paid dollars" against "paid 500 dollars" | `near-match` |
| The cited page has no chunks, and the quote is on another page | `cannot-check`, with the other page listed |
| A quote over pages 4 and 5, cited to page 4 | `verified`, `across-pages` |
| A quote fully on page 5, cited to page 4 | `found-elsewhere` |
| The clock runs out after the first document | The rest are `cannot-check` |
| A page of a draft | `verified`, with the draft mark |
| An item with `lineStart` | `INVALID_PARAMS`: line checks are not supported yet |

**Last check, by a person:** run it on a brief that someone has already checked by hand. It passes if no
`verified` item is wrong, and no page without text reads `not-matched`.

## Out of scope

- Line ranges ([task 98](./98-transcript-lines.md)), printed page numbers, paraphrases, case-law quotes, and
  finding the citations in a brief.
- Live OCR or PDF reading.
