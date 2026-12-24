# Ask about one page, and get an honest zero

**Status:** Done 2026-12-24, not deployed · **Effort:** S–M · **Priority:** P0 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md), recommendation 2
**Depends on:** [`87-cursor-fingerprint.md`](./87-cursor-fingerprint.md), [`88-where-clause-safety.md`](./88-where-clause-safety.md)

Field names and code citations only. No case data.

## Problem

A citation check asks: is this phrase on page N of document D? `whereClauses` can already filter by page,
but no document says how. Worse, the zero is wrong:

- A scan of one page that finds nothing says the phrase is absent from the **whole case**.
- A filter on a page that does not exist reads 0 chunks and still says "proven absent".

A page with no OCR text would then look like proof that the quotation is not there.

## What we have

| Fact | Where |
|---|---|
| `whereClauses` goes into the filter for both search paths | `src/lib/mcp/tools/scan-for-pattern.ts:991-993` |
| The parameter's description names no column | `scan-for-pattern.ts:689-694` |
| The filter code has `documentId` and one `pageNumber` | `src/lib/vector/vector-store.ts:1008-1018` |
| The three absence sentences use case ids only | `scan-for-pattern.ts:1026`, `:1151`, `:1172` |
| The count takes case ids only | `src/lib/mcp/corpus-denominator.ts:91-94` |

**It works today, with this syntax:**

```
whereClauses: ["document_id = '<documentId>'", "page_number IN (2, 3)"]
```

Put single quotes around text and none around numbers: `page_number = '3'` fails. Verified on a synthetic table:
`page_number = 3`, `IN (2, 3)` and `BETWEEN 2 AND 4` give the same rows on both paths. Until this task ships, do
not trust "proven absent" with a filter.

## Approach

Add two typed parameters: `documentId` and `pages` (a list of whole numbers). Count only the chunks that
the filter covers. Give "nothing to search here" its own answer.

## Work

| # | Item | Status |
|---|---|---|
| 0 | Now, before the code: put the syntax and its limits in `skills/soundsuite-mcp/SKILL.md:179`. | Done. |
| 1 | Add `documentId` and `pages` to the schema. `pages` needs a `documentId`. Each page is 1 or more. Limit the list length. | Done. 1 to 100 pages. |
| 2 | If the document does not exist, or is outside the case scope, return `INVALID_PARAMS`. | Done. |
| 3 | With any filter, count the chunks the filter covers, and name the filter in the sentence. | Done, from the same table version as the scan. The sentence is "proven absent from those N chunks only", with the name of the filter. |
| 4 | If that count is 0, say: "No indexed text for this document and page. Nothing was searched." Never use "proven" there. | Done, before any search. When only some of the pages have no text, a warning names them. |
| 5 | Do the same for `whereClauses`. | Done. |
| 6 | Add the new fields to the cursor key (task 87). | Done. The order of the pages does not matter. |
| 7 | Say in the description that `pages` is the PDF page, and that a phrase over a page break is not found. | Done. It also names a chunk break. |

**Measured** on a copy of the local store (40,837 chunks): the count of what the filter covers takes about 18 ms for
one document and about 50 ms for a filter that allows every chunk. A call with no filter does not do it.

## Risks

- **Ship items 1, 3 and 4 together.** A page filter makes the false "proven" much easier to reach.
- The printed page of a transcript can differ from the PDF page ([task 98](./98-transcript-lines.md)).

## Acceptance

| Check | Expected | Today |
|---|---|---|
| `documentId` with `pages: [3]`, for a keyword pattern and a full-scan pattern | Only page 3 of that document | Fails: unknown parameter |
| `pages` with no `documentId` | `INVALID_PARAMS` with a clear message | Fails: unknown parameter |
| A page with no chunks | "Nothing was searched". No "proven" | Fails |
| A page with 3 chunks and no match | "Absent" is claimed for those 3 chunks only | Fails: it says 3 were read, then claims absence for the whole case |
| The `whereClauses` page filter on both paths | Same rows | Passes; keep it as a test |

## Out of scope

- A range parameter and a list of documents. `pages` covers the need.
- The same parameters on `query_case_knowledge`.
