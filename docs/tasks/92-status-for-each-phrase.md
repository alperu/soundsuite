# Search many phrases at once, with an answer for each

**Status:** Done 2026-12-24, not deployed · **Effort:** M · **Priority:** P1 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md), recommendation 5
**Depends on:** [`83`](./83-search-the-current-table.md), [`85`](./85-scan-matches-added-text.md), [`87`](./87-cursor-fingerprint.md), [`90`](./90-shared-quote-and-page-text.md)
(task 90 is not built. This task did not need it: see "Limits")

Counts, field names and code citations only. No case data. Examples are invented.

## Problem

Callers join phrases with `|` to save calls. That goes wrong in three ways:

1. **A row names one hit only.** If a chunk holds three phrases, `match` names the first. The caller thinks
   the other two were not found.
2. **A common phrase fills the page.** The cursor says there is more. It does not say which phrases were not
   reached. In the field report, one branch took 25 of 60 rows.
3. **Plain text is read as regex.** `$500 (net)` is in the text. The scan returns 0 rows and says "proven
   absent".

All three are verified on synthetic data.

## What we have

| Fact | Where |
|---|---|
| One search for each row, one hit kept | `src/lib/mcp/tools/scan-for-pattern.ts:1298-1301` |
| A full scan stops one row past the limit, in table order | `scan-for-pattern.ts:790-830` |
| `alternationSegments` splits at every `\|`, even inside a group | `scan-for-pattern.ts:271-273` |

## Approach

Add `patterns: string[]` as another way to call the tool, instead of `pattern`. Each entry is plain text, not
regex. Read the whole scope once and test every phrase on every chunk.

Return one entry for each phrase:

| Status | Meaning |
|---|---|
| `found` | With the count, the first rows, and `more: true` if rows were left out |
| `absent-over-index` | Only after a complete scan, with the denominator |
| `not-reached` | The scan stopped early |

## Work

| # | Item | Status |
|---|---|---|
| 0 | Now: say in the tool description that `match` names one hit only. | ☑ Done |
| 1 | Add `patterns` and `perPatternLimit`. The limit applies to rows returned, not to rows read. Limit the number of phrases. | ☑ 1 to 50 phrases; `perPatternLimit` 1 to 50, default 5 |
| 2 | Return the status for each phrase. Apply the rules of tasks 83 and 89 before any absence. | ☑ `phrases[]`; one shared function decides when a zero is proven |
| 3 | Name every phrase that a row holds, in `matches`. | ☑ Done |
| 4 | With `pattern`, warn when `$`, `(`, `)`, `?` or `+` looks like plain text. | ☑ Done. It is a hint, so it can miss a case |
| 5 | Leave `pattern` and `match` as they are. | ☑ Done |

## Risks

- **Do not split a caller's regex at `|`.** It cuts `(a|b)c` in the wrong place. Phrases must come as a list.
- Test each phrase on its own. One joined regex hides a short phrase inside a longer one.
- Each phrase adds work for each chunk. Measure against the 10-second limit (`scan-for-pattern.ts:625`).

## Acceptance

| Check | Expected | Today |
|---|---|---|
| One chunk holds phrases A, B and C | All three named | Fails: only the first |
| "copper lantern" and "the copper lantern fell" in one chunk | Both named | Fails: only the longer |
| 30 chunks with a common phrase, then 1 with a rare one, and a third phrase that is absent. Limit 5 each | Common: count 30, 5 rows, `more`. Rare: 1 row. Third: `absent-over-index` | Fails |
| The clock runs out | `not-reached`, never absent | Fails |
| `$500 (net)` | Found | Fails |

## Result

New tests: `src/lib/mcp/tools/__tests__/scan-for-pattern-phrases.test.ts` (41; 37 at first). 21 of them failed before the fix.

| Phrases in one call | Time for 40,837 chunks (local copy) |
|---|---|
| 1 | 2.6 s |
| 10 | 2.8 s |
| 50 | 3.5 s |

The limit is 10 seconds. `count` for two phrases was the same as a separate count over the raw table.

**Also fixed:** a literal pattern was escaped before it was folded. `…` folds to three dots, so `Wait … for` matched
any three characters. The tool now folds first.

**Also fixed:** a scan that read 0 chunks could say "proven absent" when the size of the index was not known. It now
says "Nothing was searched", with `pattern` and with `patterns`.

## Limits

- A phrase that runs over a chunk break or a page break is not found, so `absent-over-index` does not speak for it.
  Task 90 must solve this.
- A phrase also matches inside a longer word.

## Out of scope

- A cursor that carries counts for each phrase. When the scan stops early, `not-reached` is enough for now.
- Checking a phrase against a cited page. That is [task 91](./91-verify-citation.md).
