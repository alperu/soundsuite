# Search must find "filed by" and "filed on"

**Status:** Partly done (item 6 open) · **Effort:** M · **Priority:** P2 · **Created:** 2026-12-24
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
| 1 | Tag filter: for a person or record value, compare with the raw value and with its `val`. | Done, on one expression that reads the id from either shape, so "not equal" is right too |
| 2 | Boolean search: read `judgeRef`, `movantRef` and `respondentRef` from the tags too. | Done, for Motion rows. `judgeRef!=@id` also gave the matches before; it now gives the rest |
| 3 | Boolean search: add `authoredBy`, and the word `filedBy` for it. | Done. It finds filings, not cases. The filter picker offers it too |
| 4 | Person graph: read the tags too. | Done |
| 5 | Point the "filed" words at `Filing.filingDate`, in both lists. | Done. The chips also no longer add the word `motionEvent`, which searched the text for that word. `filedOn` keeps the operator that the user typed |
| 6 | Test the free-text search. It builds `authoredBy==@id` when it takes a person as the author (`src/lib/search/freetext-interpreter.ts:788-789`), so it needs items 1 and 3. | Open. The person part works. The text also gives `motionEvent and kind=="filed"`, and that table has 0 local rows, so the whole filter finds nothing. Existing tests fix that shape, so it needs a decision |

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

## Tests

`src/lib/legal/__tests__/haystack-filter-sql.test.ts` runs the filter on a real SQLite in memory.
`src/lib/search/__tests__/filed-by-and-filed-on.test.ts` covers the words, the chips and the free text.

On a copy of the local data: `filedBy` finds 5 of 5 filings, the graph finds 5 of 5 motions with a movant
tag, and `filedOn` finds 34 of 34 dated filings.

## Not done

- Item 6, see above.
- `filedBy` under `or` is still a plain text search, as it is for judge and movant.
- `clerkRef` and `reporterRef` searches still read `MotionEvent` only, which has 0 local rows.
- `movantRef` on an attachment or a Reporter's Record does not count. Only Motion rows do, as before.

## Out of scope

- Changing the shape that saves use. Do that later, after the reader accepts both.
