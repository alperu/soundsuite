# "Proven absent" for text that is in the index

**Status:** Items 1 to 3 done (2026-12-24, not deployed). Item 4 needs a decision · **Effort:** S · **Priority:** P0 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md)
**Depends on:** nothing. Tests must use a fully indexed table (see [task 84](./84-keyword-index-coverage.md))

Field names and code citations only. No case data. Examples are invented.

## Problem

The scan can say "proven absent" and be wrong, even when the index is healthy. Tasks
[14](./14-alternation-recall-and-speaker-attribution.md) and
[15](./15-branch-coverage-generalisation.md) set the rule for "proven". Two cases get past it:

1. **A word inside a longer token.** The text holds `lanternlight`, or a joined OCR word such as `thelantern`.
   Keyword search looks for whole tokens. A plain plural is safe: the index stems `lanterns` to `lantern`.
2. **A word whose stem is a stopword.** The index turns `willing` into `will`, then drops it. The tool
   compares the full word with its stopword list, so it thinks the index can find it.

Verified on synthetic data: `lantern|quartz` and `\bwilling\b|\bzircon\b` returned 0 rows and "proven
absent", with the text in the table. `\bwills\b|\bquartz\b` lost a row with no warning.

## What we have

| Fact | Where |
|---|---|
| The stopword list is compared with the word as written | `src/lib/mcp/tools/scan-for-pattern.ts:228-238` |
| The index is built with stemming | `src/lib/vector/vector-store.ts:257` |
| "Proven" needs a covered keyword set and an uncapped pool | `scan-for-pattern.ts:982-983`, `:1144` |
| The zero-row rescue skips patterns with `\|` or a space | `scan-for-pattern.ts:984` |

## Approach

First stop the false claim. Then decide how much more to scan.

A branch counts as covered only if its keyword has `\b` on both sides, its stem is not a stopword, and the
word is not too long for the index. A 45-character word was not findable in a test table.

## Work

| # | Item | Status |
|---|---|---|
| 1 | If a branch is not covered by the rule above, do not say "proven". Warn, and name the branch. | ✅ `unprovenBranches` in `scan-for-pattern.ts`. It does not change the strategy. |
| 2 | Stem the word before the stopword check, with the same rules as the index. If that is not possible, treat a stopword plus a common ending as not findable. | ✅ `stemsToStopword`. No stemmer is installed, so it uses endings. Checked against a real index with 236,930 words: it flags all 347 that the index drops. The index also drops `willful`, `willfully`, `its`, `being` and `theirs`. It also drops a word of 40 characters or more. Such a branch now causes a full scan, as a stopword did before. |
| 3 | Apply the warning to answers with rows too. A lost branch is silent today. | ✅ |
| 4 | **Decision:** run a full scan for such patterns? It is right for MCP callers. It also slows `GET /api/search/pattern`, which sends the user's raw text. | ☐ |

## Risks

- Do not fix this by adding a few words to the list. The set of such words has no end.
- The dashboard sends `\bword\b` (`src/app/api/search/ai/route.ts:165`,
  `src/lib/search/deep-search.ts:687`), so ordinary words stay on the fast path.

## Acceptance

| Check | Expected | Before this task |
|---|---|---|
| The text holds only `lanternlight`. Scan `lantern\|quartz` | The row, or no "proven" | Fails. Do not use `lanterns`: it passes today |
| One row holds `wills`, another `quartz`. Scan `\bwills\b\|\bquartz\b` | Both rows, or a warning that names the branch | Fails |
| An alternation of ordinary words, each with `\b` on both sides | No full scan | Passes; must stay so |

All rows pass now: `scan-for-pattern-proven-absence.test.ts`, on a real index.

The task also fixes a third case. A pattern such as `\bGarcía\b|\bLópez\b` was cut at the accent, so the search
asked for `Garc` and `pez`. It now asks for the folded words.

## Accents: closed in the review (2026-12-24)

The index cuts the ending of a word before it removes the accents. So `résumés` in a document is stored in another
form than `resumes` in a pattern, and `\bresumes\b|\bzircon\b` said "proven" with the word in the table. Also, the
fold of the tool left `ı`, `ø`, `ł`, `đ`, `æ`, `ß` and some others as they were, so not even a full scan found them.

- The fold now turns these letters into the letters that the index uses.
- Before a keyword answer claims that it is complete, the tool reads the rows with a letter outside a-z. If one of
  them matches and the keyword search did not give it, the tool runs a full scan and says why.

Local copy: 203 of the 2,842 words with such letters, each sent as `\bword\b`. Before: 89 false "proven absent". After: 0
(5 words get "proven absent" because they touch a digit or a `_`, so `\b` does not match there).
**Cost:** a keyword search that ends its answer takes about 0.3 s more on 40,837 chunks. A search that needs the full
scan takes up to 2 s.

## Out of scope

- Counts from the local copy for this fault. That table also has the loss in task 84, so they prove
  nothing here.
