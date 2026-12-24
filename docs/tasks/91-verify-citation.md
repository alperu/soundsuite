# `verify_citation`: check a whole brief in one call

**Status:** Partly done — items 1 to 7 done, item 8 and the check by a person open · **Effort:** M · **Priority:** P1 · **Created:** 2026-12-24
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
| 1 | The tool, its input checks and the five verdicts. Reject unknown keys inside each item. | ☑ `verify-citation.ts` |
| 2 | Accept a skipped number as `verified` only when it is 1 to 25, starts a line, and the page shows a run of such numbers. Judge the page, not the filing type: transcript pages also sit inside clerk's records. | ☑ A run of 5 or more, `printedLineNumbers` |
| 3 | Return each document once in a table, with its label and draft mark. Rows point to it. Send no page text. | ☑ |
| 4 | List at most three other pages, with the total. Put the nearest page of the same document first. | ☑ |
| 5 | When time runs out, mark open items `cannot-check`. Never `not-matched`. | ☑ Also when the store gives fewer rows than it holds |
| 6 | Measure the final response with drafts and long labels. Then set the limit on items. | ☑ 150 items, see below |
| 7 | Skip index rows that belong to no document. Log counts, never a quote. | ☑ `rowsOfNoDocument` |
| 8 | Second step: accept `{ record, volume, supplement }` instead of `documentId`. `supplement` carries its number. If more than one document fits, return the choices and do not pick. | ☐ Not started |

## What the build added to the design

- More reasons for `near-match`: `spacing` (OCR joined or split words), `missing-text` (the index left text
  out between two chunks, or their order is not sure), `speaker-label`, and `different-number`.
- More reasons for `cannot-check`: `little-text` (the page has less text than the quotation) and
  `altered-quote` (the quotation holds `...` or `[ ]`, and it is not found as it stands).
- A quotation cannot use a printed line number as a word.
- A part of a number is not exact: "5 percent" against ".5 percent" or "-5 percent", or "2 acres" against "5½ acres", is a
  `near-match` (`punctuation`).
- An answer with an `across-pages` item has a note: text can stand between the two parts.

## Measured (local copy, 40,837 chunks, 5 cases, counts only)

| Check | Result |
|---|---|
| 1,126 real passages with two different neighbour words changed over | 0 `verified` |
| 300 real passages with one word replaced | 0 `verified` |
| 300 passages made from two pages | 0 `verified` |
| 300 real passages, right page | 263 `verified`, 37 `near-match`, 0 `not-matched` |
| Time for 150 items | 3 to 5 seconds, on a busy machine |
| Response for 150 items | 20 to 30 KB. Most: 34 KB, with each item found elsewhere, long names and drafts |
| The same response as the bridge prints it | 28 to 51 KB, at most 56 KB. The bridge sends both forms: 90 KB |

The limit is 150 items and the time limit is 10 seconds. The server was not measured.

## Risks

- **`not-matched` is weak.** It means "not matched in the indexed text", never "not in the record". Return the
  length of the page text beside it.
- **`verified` does not mean "filed".** Show the draft mark. Say so in the description.
- `page` is the PDF page. In a volume with an offset, a right citation can read `found-elsewhere`. Return
  `pageBasis: 'pdf'`.
- The bridge sends each result twice (`scripts/mcp-bridge/bridge.mjs:289-297`). A client with a low limit may
  need fewer than 150 items in one call.
- **A page join can hide a footer or a signature block.** The index does not say what it left out at the end of
  a page. So `across-pages` means that the words are on the two pages, in order, and `pages` names both.
- **A quotation can leave out the words around it.** "guilty" is `verified` on a page that says "not guilty". The tool
  checks the words that it gets, not what they leave out.
- There is no minimum quote length. A quotation of one or two words is `verified` easily and proves little.

## Acceptance

The tool did not exist, so every row failed before. All rows pass now (`verify-citation.test.ts`).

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

**Last check, by a person (open):** run it on a brief that someone has already checked by hand. It passes if no
`verified` item is wrong, and no page without text reads `not-matched`.

## Out of scope

- Line ranges ([task 98](./98-transcript-lines.md)), printed page numbers, paraphrases, case-law quotes, and
  finding the citations in a brief.
- Live OCR or PDF reading.
