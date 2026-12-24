# A filter clause must not leave the case it is scoped to

**Status:** Proposed · **Effort:** S · **Priority:** P1 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md)
**Depends on:** nothing. Ship it before or with [task 89](./89-page-filter-and-its-denominator.md)

Field names and code citations only. No case data.

## Problem

`whereClauses` takes raw SQL. The store joins the clauses with `AND` and adds no brackets. SQL reads `AND`
before `OR`, so one clause with `OR` cancels the case filter.

Verified on a synthetic table, on both search paths:

- Scoped to case A, `page_number = 3 OR case_id = 'B'` returned rows from case B.
- The same shape returned draft rows when the caller asked for filed ones.
- A stray `)` or a `--` made LanceDB ignore every clause after it.

This gives wrong answers. It does not give new access: `caseId` is optional, so a call with no scope returns
the same rows today.

## What we have

| Fact | Where |
|---|---|
| Raw clauses are added and joined | `src/lib/vector/vector-store.ts:1044-1050` |
| `documentId` goes into double quotes with no escaping. Other text filters do the same | `src/lib/vector/vector-store.ts:1002-1029` |
| Two callers add the scope after other clauses | `src/lib/search/deep-search.ts:756`, `src/lib/search/gather-evidence.ts:350` |
| One route joins clauses with its own code | `src/app/api/search/chunk-preview/route.ts:74` |
| The query parser puts quotes around numbers for `==`, and LanceDB rejects that | `src/lib/search/boolean-to-fts.ts:92`, `:340` |

## Approach

Reject what is unsafe, put brackets around the rest, then check the rows that come back.

**Brackets alone are not enough.** With brackets added, `1=1) OR (case_id = 'B'` still leaves the scope (verified on a
synthetic table).

## Work

| # | Item | Status |
|---|---|---|
| 1 | In `buildWhereClause`, reject a clause with unbalanced brackets or an open quote. Reject `;`, `--` and `/*` outside a quoted string. Put brackets around the rest. | ☐ |
| 2 | Return `INVALID_PARAMS` and name the columns a caller may use. Today the error is generic. | ☐ |
| 3 | Put scope and draft conditions first. | ☐ |
| 4 | Check the case and draft status of each returned row. Drop a row outside the scope and warn. | ☐ |
| 5 | Escape every text value in one shared place. | ☐ |
| 6 | Use the same code in the chunk preview route. | ☐ |
| 7 | Stop putting quotes around numbers for `==`. First confirm the fault from the dashboard: the clause fails, but nobody has run the full path. | ☐ |

## Risks

- **Item 4 must not touch the scan offset.** Apply it to the returned rows, not inside `runFullScan`. A
  change there would break the cursor.
- Our bracket check can differ from LanceDB's own parser. Item 4 is there for that reason.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| Case A with `page_number = 3 OR case_id = 'B'` | No row from case B, on both paths | Fails |
| `['1=1)', 'page_number = 3']` | `INVALID_PARAMS` | Fails |
| Filed only, plus an `OR` clause | No draft row | Fails |
| A document id that holds a double quote | Never returns another document | Fails |
| Five ordinary clauses: `=`, `IN`, `BETWEEN`, `LIKE`, and an `OR` in brackets | Same rows as today | Passes; must stay so |

## Out of scope

- Removing `whereClauses` from the public tools. The dashboard needs it, and removal would not protect
  anything today. Look at it again if API keys ever get a case scope.
