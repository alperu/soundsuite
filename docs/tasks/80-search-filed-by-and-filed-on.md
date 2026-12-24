# Search must find "filed by" and "filed on"

**Status:** Proposed · **Effort:** M · **Priority:** P2 · **Created:** 2026-12-24
**Plan:** [`../PLAN-case-tags-and-persona-picker.md`](../PLAN-case-tags-and-persona-picker.md)
**Depends on:** [71](./71-filed-by-slot-and-ref-names.md), [72](./72-one-filed-date.md)

Counts, field names and code citations only. No case data.

## Problem

A user can set who filed a document and when, but search does not find it. The values are in the tags.
Search looks in other places, or for another shape.

## What we have

| Fault | Where |
|---|---|
| The tag filter compares the raw stored value with the text `"@id"` | `src/lib/legal/haystack-filter-sql.ts:168-174`, `:277-285` |
| Most saves store an object instead. A read turns `"@id"` into an object, and the panel posts it back. | `src/lib/legal/hayson.ts:61-62`, `src/components/case/tag-panel.tsx:295-300` |
| Tag-fill stores the object too | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:315` |
| Search for judge, movant and respondent reads Motion columns only | `src/lib/search/boolean-to-fts.ts:106-108`, `:575-583` |
| The person graph reads the same columns only | `src/lib/search/graph-expand.ts:143-147` |
| `authoredBy` has no search rule, so it becomes a plain text search | `src/lib/search/boolean-to-fts.ts:297-303` |
| `filedOn`, `filedAfter` and `filedBefore` point to `courtFilingDate`, which has no search rule | `src/lib/search/boolean-query.ts:56-58` |
| A second list sends `filedAfter` and `filedBefore` to `courtFilingDate` too | `src/lib/search/haystack-query-builder.ts:101-102` |

Local data: 4 of 5 `authoredBy` values are objects and 1 is text, so a filter by id can match 1 of 5. All
64 Motion rows have empty person columns, while 5 have a `movantRef` tag. `MotionEvent`, the table that
holds `courtFilingDate`, has 0 rows.

## Approach

Fix the reader first, so that old rows work with no data change.

- The tag filter accepts both shapes.
- Person search reads the tags as well as the columns. The tag wins.
- The three "filed" words read `Filing.filingDate`, which task 72 keeps correct.

Do not copy tags into the person columns. One fact would then be stored twice, and an old
column could win over the user's new choice.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Tag filter: for a person or record value, compare with the raw value and with its `val`. | ☐ |
| 2 | Boolean search: read `judgeRef`, `movantRef` and `respondentRef` from the tags too. | ☐ |
| 3 | Boolean search: add `authoredBy`, and the word `filedBy` for it. | ☐ |
| 4 | Person graph: read the tags too. | ☐ |
| 5 | Point the "filed" words at `Filing.filingDate`, in both lists. | ☐ |
| 6 | Test the free-text search. It builds `authoredBy==@id` when it takes a person as the author (`src/lib/search/freetext-interpreter.ts:788-789`), so it needs items 1 and 3. | ☐ |

## Risks

- **"Not equal" needs care.** With two shapes, a row must fail both tests to count as different.
- **Filings and cases:** person search returns whole cases today (`boolean-to-fts.ts:577-582`). Say in
  the search help whether `filedBy` finds filings or cases.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| Two invented rows, one of each shape. Filter `authoredBy==@p1`. | Both match | Fails: one |
| The same rows, filter `authoredBy==@p2` | None match | Passes today |
| Invented motion with only a `movantRef` tag. Search `movantRef==@p1`. | Found | Fails |
| Invented filing dated 2020-01-02. Search `filedOn` for that day. | Found | Fails |

## Out of scope

- Changing the shape that saves use. Do that later, after the reader accepts both.
