# The keyword index covers no rows, and search loses matches in silence

**Status:** Proposed · **Effort:** S · **Priority:** P0 · **Created:** 2026-12-24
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
| 1 | **Operator, needs approval.** Read `indexStats` on the server (done 2026-12-24: 0 indexed, 46,555 not). Back up the LanceDB folder. Run `optimize()`. Read `indexStats` again. | ☐ |
| 2 | Call `optimize()` after an ingest run and after a page repair. Not after each document. | ☐ |
| 3 | Read `indexStats` before a keyword search, with a short cache. If any row is outside the index, do not say "proven" or "exhaustive". Warn with the number of rows. | ☐ |
| 4 | In that state, run a full scan for MCP callers. For the dashboard, warn only. Both use the same entry point, so pass a flag in the execution context. | ☐ |
| 5 | Show indexed and unindexed rows in `corpus_status`. | ☐ |
| 6 | Check `query_case_knowledge`. It uses the same index. | ☐ |

## Risks

- `optimize()` may change the row order. Cursors made before it are then unsafe (task 83, item 4).
- Its time on the real table is not measured. Run it when no ingest is running.
- A run in another process does not reach the server until the server refreshes its table (task 83).

## Acceptance

| Check | Expected | Today |
|---|---|---|
| Scratch table: index a few rows, add 2,000, with 60% holding one word twice. Scan for the word | 1,200 rows over all pages, or a warning that names the unindexed rows | Fails: 4 rows in one run, 9 in another, with no warning |
| The same after `optimize()` | 1,200 rows | Passes |
| `indexStats` on the server after item 1 | 0 unindexed rows | Not measured |

**Use a word that appears twice in a row.** With one use in each row, the test passes today and proves
nothing.

## Out of scope

- The missing third copy in the field report. That was a full scan, so this cannot explain it. For the short
  phrase, the report does not say which scan it was in. If it was only in the keyword scan, this is a candidate.
