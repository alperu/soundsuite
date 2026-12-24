# One module for matching a quote, and one for the text of a page

**Status:** Done · **Effort:** M · **Priority:** P1 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md)
**Depends on:** the helper in [`85-scan-matches-added-text.md`](./85-scan-matches-added-text.md), item 1
**Needed by:** [`91-verify-citation.md`](./91-verify-citation.md), [`92-status-for-each-phrase.md`](./92-status-for-each-phrase.md), [`99-ocr-tolerant-matching.md`](./99-ocr-tolerant-matching.md)

Counts, field names and code citations only. No case data. Examples are invented.

## Problem

To check a quote against a page, code needs two things that do not exist yet:

1. **The matching rules, outside the scan tool.** They are private to one file.
2. **The text of a page.** The store holds chunks. A quote can cross two chunks, or two pages, and then no
   chunk holds it.

In a sample of 1,751 quotes over a page break (local copy), a check of one page found 1. Joining the two
pages found 1,032.

The matching rules also had a fault with plain phrases. They escaped the phrase first and folded it second.
So the single character `…` became three dots, and each dot matched any character. Task 92 already changed
that order. What was left: with `pattern`, a tab or a line end in the phrase did not match a space.

## What we have

| Fact | Where |
|---|---|
| Folding, line tolerance and pattern preparation (moved by item 1) | `src/lib/mcp/text-match.ts` |
| Text is cut page by page | `src/lib/ingestion/langchain-text-chunker.ts:226-236`, `src/lib/ingestion/structured-chunker.ts:103-104` |
| The scan read already returns chunk order, exhibit path and heading path | `src/lib/vector/vector-store.ts:146-151` |

## Approach

Two small modules, for example `src/lib/mcp/text-match.ts` and `src/lib/mcp/page-text.ts`.

Build a page like this: take its chunks, keep each exhibit image apart from the main text, sort by chunk
number, remove the added line, remove repeated headings and overlap, then join.

A join is exact only when the index shows that one chunk follows the other. The structured chunker stores the
block numbers, so a step over a number shows left-out text. In the older chunks, an exact overlap of 20
characters or more shows it. When the index lost a chunk number between two chunks, they never join. In all other places the text gets a mark. An exact match cannot cross the mark.
A near match can, with the reason `missing-text`.

## Measured (local copy, 91 documents, counts only)

| Check | Result |
|---|---|
| Same page, same heading, next block number | 1,369 of 1,381 joins follow each other in the stored page text |
| Same page, a new heading between | 1,927 of 2,001 |
| A table and the text beside it | 506 of 585, so this join is never exact |
| 2,991 quotes from the stored page text | 1,873 exact, 1,089 near, 29 not found (when the index holds the letters) |

## Work

| # | Item | Status |
|---|---|---|
| 1 | Move the matching functions with no change in behaviour. The scan tool imports them. | ☑ No test changed |
| 2 | Separate change: for a plain phrase, fold, turn all whitespace into spaces, then escape. | ☑ With `linePermissive: false` the spacing stays exact |
| 3 | Build the page text as above. Return its length too. | ☑ `buildDocumentText` |
| 4 | Join a page with the next one, and say which pages a match covers. | ☑ `findQuote` gives the first and the last page |
| 5 | Tests for both modules. | ☑ `text-match.test.ts`, `page-text.test.ts` |

## Risks

- **A wrong join can create a phrase that is on no page.** In the local copy, 27 documents have repeated
  chunk numbers. For those, accept an exact match inside one chunk only.
- Never join two exhibit images, or an image and the main text.
- Page headers and footers can sit between two pages and hide a match. That gives a miss, not a false hit.

## Acceptance

| Check | Expected | Before this task |
|---|---|---|
| All scan suites after item 1 | Pass with no test changed | — |
| Phrase `one … two` against text with three other characters in that place | No match | Passed: task 92 |
| Phrase with full-width brackets inside it, `amount （net） due`, with the same text on the page | Match | Passed: task 92 |
| Phrase `（net）` alone | `match` holds the brackets | Passed: task 92 |
| Phrase with a tab, text with a space | Match | Failed with `pattern`, passed with `patterns` |
| Page 4 ends "the court will", page 5 starts "take a recess" | The joined text matches, on pages 4 and 5 | No such code |
| A quote over two chunks of one page | Match | No such code |

## Out of scope

- New overlap between chunks. That needs a re-index ([task 21](./21-chunk-overlap-defect.md)).
- `PageCache` as a second source of text. It may differ from what is indexed.
