# One module for matching a quote, and one for the text of a page

**Status:** Proposed · **Effort:** M · **Priority:** P1 · **Created:** 2026-12-24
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

The matching rules also have a fault with plain phrases. They escape the phrase first and fold it second.
So the single character `…` becomes three dots, and each dot matches any character.

## What we have

| Fact | Where |
|---|---|
| Folding, line tolerance and pattern preparation are not exported | `src/lib/mcp/tools/scan-for-pattern.ts:403-452`, `:465-532`, `:551-587` |
| Escape first, fold second | `scan-for-pattern.ts:559-560` |
| Only a plain space becomes a gap. A tab in a quote does not match a space | `scan-for-pattern.ts:509` |
| Text is cut page by page | `src/lib/ingestion/langchain-text-chunker.ts:226-236`, `src/lib/ingestion/structured-chunker.ts:103-104` |
| The scan read already returns chunk order, exhibit path and heading path | `src/lib/vector/vector-store.ts:146-151` |

## Approach

Two small modules, for example `src/lib/mcp/text-match.ts` and `src/lib/mcp/page-text.ts`.

Build a page like this: take its chunks, keep each exhibit image apart from the main text, sort by chunk
number, remove the added line, remove repeated headings and overlap, then join.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Move the matching functions with no change in behaviour. The scan tool imports them. | ☐ |
| 2 | Separate change: for a plain phrase, fold, turn all whitespace into spaces, then escape. | ☐ |
| 3 | Build the page text as above. Return its length too. | ☐ |
| 4 | Join a page with the next one, and say which pages a match covers. | ☐ |
| 5 | Tests for both modules. | ☐ |

## Risks

- **A wrong join can create a phrase that is on no page.** In the local copy, 27 documents have repeated
  chunk numbers. For those, accept a match inside one chunk only.
- Never join two exhibit images, or an image and the main text.
- Page headers and footers can sit between two pages and hide a match. That gives a miss, not a false hit.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| All scan suites after item 1 | Pass with no test changed | — |
| Phrase `one … two` against text with three other characters in that place | No match | Fails |
| Phrase with full-width brackets inside it, `amount （net） due`, with the same text on the page | Match | Fails |
| Phrase `（net）` alone | `match` holds the brackets | Fails: the row returns, but `match` is `net` |
| Phrase with a tab, text with a space | Match | Fails |
| Page 4 ends "the court will", page 5 starts "take a recess" | The joined text matches, on pages 4 and 5 | Fails: no such code |
| A quote over two chunks of one page | Match | Fails |

## Out of scope

- New overlap between chunks. That needs a re-index ([task 21](./21-chunk-overlap-defect.md)).
- `PageCache` as a second source of text. It may differ from what is indexed.
