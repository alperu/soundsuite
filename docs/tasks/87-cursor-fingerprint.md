# A cursor must belong to one query

**Status:** Done (2026-12-24, not deployed) · **Effort:** XS · **Priority:** P1 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md)
**Depends on:** nothing. Ship it before [task 89](./89-page-filter-and-its-denominator.md)

Field names and code citations only. No case data.

## Problem

The tool rejects a cursor that comes from another query. The check misses two cases:

1. The key is cut to 200 characters. A long pattern pushes the case ids out of it.
2. The key does not hold `whereClauses`, `mode`, `linePermissive` or `fold`.

The tool then skips rows and says nothing. In a synthetic run, a cursor from case A was accepted for case B
and returned 7 of 12 rows, with no warning and no cursor. A citation check sends long patterns, so it is
likely to meet this.

## What we have

| Fact | Where |
|---|---|
| The key is `pattern\|caseIds`, cut to 200 characters | `src/lib/mcp/tools/scan-for-pattern.ts:598-601` |
| The only check | `scan-for-pattern.ts:858` |
| The tests use short patterns only | `src/lib/mcp/tools/__tests__/scan-for-pattern-regex.test.ts:298-305` |

## Approach

Use a SHA-256 hash of everything that changes which rows match.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Hash the full pattern, sorted case ids, `whereClauses`, `mode`, `linePermissive` and `fold`. | ✅ `cursorKey` in `scan-for-pattern.ts`. It hashes the resolved values, so an omitted `fold` and `fold: true` are one query. |
| 2 | Leave out `limit`. A caller may change the page size between pages. | ✅ Tested with another `limit`. |
| 3 | Build the key from one object, so later filters (task 89) and phrase lists ([task 92](./92-status-for-each-phrase.md)) cannot be forgotten. | ✅ The key is built from one typed object, `ScanQueryIdentity`. |

## Risks

- Cursors in use at deploy time are rejected once. That is safe: the caller gets an error, not a short
  answer.

## Acceptance

| Check | Expected | Before this task |
|---|---|---|
| Pattern over 200 characters, cursor from case A, used with case B | `INVALID_PARAMS` | Fails: accepted |
| Short pattern, same cursor, other `whereClauses` | `INVALID_PARAMS` | Fails: accepted |
| Short pattern, same cursor, `linePermissive` changed | `INVALID_PARAMS` | Fails: accepted |
| The same query with another `limit` | Works | Passes; must stay so |

All rows pass now: `scan-for-pattern-regex.test.ts`, "a cursor belongs to one query".

## Out of scope

- Rows that move because the table changed. See [task 83](./83-search-the-current-table.md).
