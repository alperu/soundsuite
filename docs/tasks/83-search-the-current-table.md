# Search the current table, and never say "proven" when the scan came up short

**Status:** Proposed · **Effort:** S · **Priority:** P0 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md)
**Depends on:** nothing

Counts, field names and code citations only. No case data.

## Problem

On the served store, a first reader saw a full scan read 44,041 chunks "to the end of the table". It then said
the phrase was proven absent from the 46,555 indexed chunks. So 2,514 chunks were not searched, and the answer
still said "proven".

**The gap is closed on the server now.** A review scan later on 2026-12-24 read 46,555 of 46,555. A server
restart between the two scans would explain that, but nobody has confirmed one. The first numbers were not seen
again.

**Verified on a scratch table:** a held table missed a row that a second connection added, and the scan still said
"proven absent". **Diagnosed, not verified:** that this was the cause on the server.

## What we have

| Fact | Where |
|---|---|
| The registry opens the table once and keeps it | `src/lib/mcp/get-tool-registry.ts:83-88`, `src/lib/vector/vector-store.ts:208-215` |
| The count opens a new connection each time | `src/lib/mcp/corpus-denominator.ts:165-166` |
| The absence sentence prints both numbers but does not compare them | `src/lib/mcp/tools/scan-for-pattern.ts:1026-1033` |
| The cursor holds a strategy, an offset and a pattern key, but no table version | `scan-for-pattern.ts:590-596` |
| Pages use an offset with no sort | `src/lib/vector/vector-store.ts:483-486` |

In a scratch LanceDB test, a table held open did not see rows that another connection added.
`checkoutLatest()` fixed it. So did `readConsistencyInterval: 0`. No code in `src` uses either.

## Approach

1. Refresh the table before each search.
2. Say "proven" only if the scan read at least as many chunks as the count for the same scope.
3. Put the table version in the cursor. After step 1, rows can move between pages.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Confirm the cause. Read when the MCP server last started. After the next ingest, and before any restart, compare `scanned` with the count again. A new gap that a restart closes confirms it. | ☐ |
| 2 | Refresh the held table before each search and scan. Measure the added time. | ☐ |
| 3 | If `scanned` is lower than the count, do not say "proven". Say how many chunks were not read. | ☐ |
| 4 | Add the table version to the cursor. If it has changed on a later page, warn that rows may repeat or be missing. | ☐ |
| 5 | Only if it can be repeated: keyword pages may repeat or skip rows with equal scores. One reader saw this once (294 of 301 ids). Five review runs gave 301 of 301. | ☐ |

## Risks

- **Item 2 without item 4 makes paging less safe.** Today the old table keeps the order still. Ship them
  together.
- **Do not reject every cursor with an older version.** Ingest changes the version often. Reading a fixed
  version may be better, but nobody has tested it here.
- The count can grow while the scan runs. Item 3 then holds back a true claim. That is the safe error.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| Open the store, add rows through a second connection, then scan for a word only in the new rows | The rows are found | Fails |
| A scan reads fewer chunks than the count | No "proven". The gap is named | Fails |
| Take page 1, delete three earlier rows, ask for page 2 | A warning | Fails: rows 6 to 8 were skipped in silence |

Use a real scratch LanceDB table. A mock cannot show these faults.

## Out of scope

- Moving long keyword answers to a full scan. That changes strategy, so decide it separately.
- This probably does not explain the two misses in the field report.
