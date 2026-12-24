# The keyword index covers no rows, and search loses matches in silence

**Status:** Done (2026-12-24). Item 1 ran on the server; the code is not deployed · **Effort:** S · **Priority:** P0 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md)
**Depends on:** [`83-search-the-current-table.md`](./83-search-the-current-table.md), so the server sees the repaired index

Counts, field names and code citations only. No case data.

## Problem

In the local copy of the store, the keyword index covers 0 of 40,837 rows. LanceDB then searches the rows
without the index, and it loses many of them.

Scoped to one case, `scan_for_pattern` returned 1 row for a word that 12,319 chunks hold. It gave no
warning and no cursor. By the tool's own contract, that means the answer is complete.

A first reader saw the same loss on the served store: a keyword pool of 42 rows for a word that thousands of
chunks hold. The review did not repeat that.

**Verified on the server, 2026-12-24 (read-only `indexStats`):** the keyword index covers 0 of 46,555 rows. The
server has the same fault as the local copy.

## What we have

| Fact | Where |
|---|---|
| The index is created here | `src/lib/vector/vector-store.ts:252` |
| Rows are added later, and nothing updates the index | `src/lib/vector/vector-store.ts:335` |
| No code in `src` or `scripts` calls `optimize()` on the table | search |
| "Proven" depends on keywords and pool size only | `src/lib/mcp/tools/scan-for-pattern.ts:982-983`, `:1144` |
| A plan already suggests a regular `optimize()`, for speed only | `docs/PostgressUpgradeV2.md:66` |

**When it happens.** Rows outside the index are not enough. The loss began when the word appears more than
once in a row. That fits our chunks, because the added prefix repeats case words
([task 85](./85-scan-matches-added-text.md)). In every scratch test, `optimize()` brought the loss to 0.
The reason inside LanceDB is not known.

## Approach

Repair the index, keep it up to date, and stop claiming completeness while it is behind.

## Work

| # | Item | Status |
|---|---|---|
| 1 | **Operator, needs approval.** Read `indexStats` on the server (done 2026-12-24: 0 indexed, 46,555 not). Back up the LanceDB folder. Run `optimize()`. Read `indexStats` again. | ✅ It took 7 s. The index went from 0 to 46,555 rows, and the content hash stayed the same. A word that gave 6,481 rows then gave 28,760. |
| 2 | Call `optimize()` after an ingest run and after a page repair. Not after each document. | ✅ `src/lib/vector/index-update.ts`. It starts 30 s after the last request, when no document waits or is in progress, and after 1 hour at the latest. A draft index, a filing move and the two admin backfills ask for it too. |
| 3 | Read `indexStats` before a keyword search, with a short cache. If any row is outside the index, do not say "proven" or "exhaustive". Warn with the number of rows. | ✅ No cache: the read takes about 1 ms. |
| 4 | In that state, run a full scan for MCP callers. For the dashboard, warn only. Both use the same entry point, so pass a flag in the execution context. | ✅ The flag is `sessionId`, which exists: the MCP bridge sends it and the dashboard does not. In this state a full scan is also faster: 0.7 s against 1.1 s for one keyword search. |
| 5 | Show indexed and unindexed rows in `corpus_status`. | ✅ `chunks.inKeywordIndex` and `chunks.notInKeywordIndex`. |
| 6 | Check `query_case_knowledge`. It uses the same index. | ✅ It has the same loss: 6 of 1,203 rows on a test table. It now warns. It has no full scan. |

## Risks

- `optimize()` may change the row order. Cursors made before it are then unsafe (task 83, item 4).
- It took 7 s on the server and 3 s on a copy of the local store.
- A run in another process does not reach the server until the server refreshes its table (task 83).

## Acceptance

| Check | Expected | Before this task |
|---|---|---|
| Scratch table: index a few rows, add 2,000, with 60% holding one word twice. Scan for the word | 1,200 rows over all pages, or a warning that names the unindexed rows | Fails: 4 rows in one run, 9 in another, with no warning |
| The same after `optimize()` | 1,200 rows | Passes |
| `indexStats` on the server after item 1 | 0 unindexed rows | 46,555 unindexed. 0 after item 1 |

**Use a word that appears twice in a row.** With one use in each row, the test passes today and proves
nothing.

All rows pass now: `scan-for-pattern-current-table.test.ts`, `keyword-index-status.test.ts`,
`current-table.test.ts` and `index-update.test.ts`.

## What the index update does to other readers

- `optimize()` also removes old table versions, by age. A version that was the newest one until a moment ago can be
  old by that rule. A test shows a reader that then fails with "Not found". So the code keeps each version that was
  the newest at any time in the last 7 days.
- A write at the same moment is safe: 90 adds, updates and deletes gave 0 errors. The update may fail instead, and
  the code tries again later.
- An update of a row takes it out of the index. So every route that updates rows asks for an index update.
- If the process stops in the 30 s before an update, nothing asks again until the next write. The warnings show it.

**Decision for the user:** each update rewrites the table (about 570 MB for the local store), and the old files stay
for 7 days. The first run also removes all older versions, 1,586 in the local store. LanceDB also keeps 7 days by
default. The value is `VERSION_GRACE_MS` in `src/lib/vector/vector-store.ts`.

## Out of scope

- The missing third copy in the field report. That was a full scan, so this cannot explain it. For the short
  phrase, the report does not say which scan it was in. If it was only in the keyword scan, this is a candidate.
