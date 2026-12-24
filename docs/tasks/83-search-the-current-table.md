# Search the current table, and never say "proven" when the scan came up short

**Status:** Items 2 to 5 done (2026-12-24, not deployed). Item 1 needs the server · **Effort:** S · **Priority:** P0 · **Created:** 2026-12-24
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
| 1 | Confirm the cause. Read when the MCP server last started. After the next ingest, and before any restart, compare `scanned` with the count again. A new gap that a restart closes confirms it. | ☐ Needs the server. A held table that misses new rows is proven on a test table only. |
| 2 | Refresh the held table before each search and scan. Measure the added time. | ✅ `VectorStore.refresh()` runs before each read and write. A scan reads through `VectorStore.snapshot()`, one fixed version for the whole call. |
| 3 | If `scanned` is lower than the count, do not say "proven". Say how many chunks were not read. | ✅ With `whereClauses`, it says how many chunks the clauses allow, and claims nothing about the others. |
| 4 | Add the table version to the cursor. If it has changed on a later page, warn that rows may repeat or be missing. | ✅ Field `v` of the cursor. An old cursor without it still works. |
| 5 | Only if it can be repeated: keyword pages may repeat or skip rows with equal scores. One reader saw this once (294 of 301 ids). Five review runs gave 301 of 301. | ✅ Repeated on a copy of the local store: of the first 1,000 rows, 1 to 90 were lost and as many came twice, for 5 words. Each page asks for a larger limit, and LanceDB then orders equal scores differently. The scan now sorts equal scores by chunk id. The same measurement, without a regex filter, then gave 0 lost and 0 repeats. |

## Risks

- **Item 2 without item 4 makes paging less safe.** Today the old table keeps the order still. Ship them
  together.
- **Do not reject every cursor with an older version.** Ingest changes the version often. Reading a fixed
  version may be better, but nobody has tested it here.
- The count can grow while the scan runs. Item 3 then holds back a true claim. That is the safe error.

## Acceptance

| Check | Expected | Before this task |
|---|---|---|
| Open the store, add rows through a second connection, then scan for a word only in the new rows | The rows are found | Fails |
| A scan reads fewer chunks than the count | No "proven". The gap is named | Fails |
| Take page 1, delete three earlier rows, ask for page 2 | A warning | Fails: rows 6 to 8 were skipped in silence |

Use a real scratch LanceDB table. A mock cannot show these faults.

All rows pass now: `scan-for-pattern-current-table.test.ts` and `current-table.test.ts`.

## Added time per search

Measured on a copy of the local store (40,837 rows), median:

| Step | 1,586 versions, index empty | After the index update |
|---|---|---|
| Refresh | 0.82 ms | 0.06 ms |
| Open a fixed view | 1.11 ms | 0.13 ms |
| Read the version and the index state (task 84) | 1.15 ms | 0.13 ms |
| One keyword search | 1,069 ms | 4.5 ms |

## Also fixed

A delete through a held table skipped rows that another connection had added. All 7 of 7 test rows stayed.

## Still open

- `mode: "keyword"` with plain text asks for only one row more than the page. Equal scores at that edge can still
  change places. The same can happen with a regex that rejects most of the keyword rows, because the page then
  reaches the end of the pool.
- The chunk count is up to 60 seconds old. After a delete, a scan can hold back a true claim for that time.

## Out of scope

- Moving long keyword answers to a full scan. That changes strategy, so decide it separately.
- This probably does not explain the two misses in the field report.
