# Lock RR and CR citations with tests, and fix the two that are wrong

**Status:** Done (2026-12-24, not deployed) · **Effort:** S · **Priority:** P0 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md)
**Depends on:** nothing. **Do this before any other task in 83–100.**

Counts, field names and code citations only. No case data. Examples are invented.

## Rule

The user said it on 2026-12-24: **we cannot break RR and CR citations.** No task may change a correct record
citation. This task makes a test say so.

## Problem

Nothing protected the citations. No test imports the formatter or the line-number detector. A change to
either could put wrong citations in a brief, and every test would still pass.

Two forms are already wrong:

1. **The scan drops "Supp."** `scan_for_pattern` does not pass the supplemental fields to the formatter. It
   cites `CR 20` where the other two tools cite `Supp. CR 20`. That names a different record. The server
   holds 11 supplemental records: 1 clerk's and 10 reporter's.
2. **A page number becomes a line.** On page 7, text that starts with a lone `7` and two or more spaces is cited
   as `RR 7:7`. Ingest rejects this. The three tools did not.

## What we have

| Fact | Where |
|---|---|
| One formatter makes every RR and CR citation | `src/lib/citations/citation-formatter.ts:77-150` |
| The scan builds its input without the supplemental fields | `src/lib/mcp/tools/scan-for-pattern.ts:1336-1343` |
| The other two tools pass them | `src/lib/mcp/tools/query-case-knowledge.ts:725-726`, `get-chunk-context.ts:521-522` |
| Ingest rejects a line that only repeats the page number | `src/lib/ingestion/ingestion-pipeline.ts:1109-1123` |
| The three tools work the line out again, without that check | `scan-for-pattern.ts:1352-1356`, `query-case-knowledge.ts:737-739`, `get-chunk-context.ts:531-533` |

Verified by running the real formatter and detector on synthetic input. The table shows the code before this task.

**The check in ingest was too strict.** It also rejected a true line 1 on page 1. Five local title pages print the
page number `1`, and below it line 1 of the transcript. The next chunk of each page starts at line 2, so `RR 1:1` is
correct. A copy of the ingest check would have removed these five lines. The shared check keeps the line when the
number starts two lines, because a page number is printed once. Ingest now uses the same check. For 12,457 local
reporter's record chunks it gives the stored range for all 959 that have one, and a range for these five.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Golden tests for the formatter: CR and RR, one volume and many, first and second supplement, one line, a line range, no lines, with and without a case number. | ✅ 22 forms, each with and without a case number: `src/lib/citations/__tests__/citation-formatter.test.ts`. |
| 2 | Tests for the line detector: each of its three strategies, one lone number, and no numbers. | ✅ `src/lib/citations/__tests__/line-number-detector.test.ts`. |
| 3 | One synthetic row through all three tools. The three citations must be equal. | ✅ 15 rows, each through the three tools: `src/lib/mcp/tools/__tests__/record-citation-parity.test.ts`. |
| 4 | Move the citation input into one shared function. All three tools use it. That fixes "Supp.". | ✅ `buildRecordCitationInput` in `src/lib/citations/record-citation-input.ts`. |
| 5 | Put the page-number check in that function. This is item 1 of [task 98](./98-transcript-lines.md). | ✅ `detectTranscriptLines` in `line-number-detector.ts`. Ingest uses it too. |
| 6 | Outside the repo: a script that saves `chunkId`, citation and page for every RR and CR row, before and after a change, and reports only the counts that differ. | ✅ Run on a copy of the local store. See the result below. |

Items 1 to 3 came first, against the old code. Only the "Supp." and page-number rows failed.

## Result on the local store

32,816 RR and CR rows, before and after the change. All of them got an RR or CR form.

| Tool | Equal | "Supp." added | False page-number line removed | Other |
|---|---|---|---|---|
| `scan_for_pattern` | 30,926 | 1,853 | 37 | 0 |
| `query_case_knowledge` | 32,779 | 0 | 37 | 0 |
| `get_chunk_context` | 32,779 | 0 | 37 | 0 |

- The 1,853 rows are all the rows of the local supplements.
- The 37 rows are pages whose text is one line that starts with the page number.
- Before, the tools gave 1,853 rows different citations. After, they agree on every row.

## How the other tasks use this

- **Search and tool tasks (83–92, 99, 100):** the golden tests must pass unchanged.
- **Tasks that change chunks or text (93, 94, 95, 21, 36, 52):** also run item 6 on a copy of the store. Chunk
  ids can change after a new parse, so compare by document, page and text. A page number must never change. A
  line may appear, or go away when it was false. Read every other difference by eye.
- **Tasks that change a filing's type (82):** the type decides CR or RR. Add one test for it.

## Acceptance

| Check | Expected | Before this task |
|---|---|---|
| Supplemental clerk's record, page 20, through the scan | `Supp. CR 20` | Fails: `CR 20` |
| Second supplement, page 20, through the scan | `2nd Supp. CR 20` | Fails: `CR 20` |
| Reporter's record, page 7, text starts with a lone `7` and two spaces | `RR 7` | Fails: `RR 7:7` |
| Page 1 with the page number `1` above, and transcript line 1 | `RR 1:1` | Passes; no test |
| Reporter's record, volume 2 of 3, page 23, lines 10 to 14 | `2 RR 23:10-14` | Passes; no test |
| The same row through all three tools | Equal | Fails for a supplement |

All rows pass now.

## Out of scope

- The printed transcript page. Task 98, items 5 and 6, checks whether it differs from the PDF page.
- New citation styles.
