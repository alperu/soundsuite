# The scan matches text that the indexer added

**Status:** Done (2026-12-24, not deployed) · **Effort:** S · **Priority:** P0 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md)
**Depends on:** nothing

Counts, field names and code citations only. No case data. Examples are invented.

## Problem

Most chunks start with a line that the indexer wrote:

```
[Case: Roe v. Doe | Filing: Motion | Summary: The movant asks for more time]
```

The scan reads it as page text. So it can report a phrase on a page that does not hold it. The summary is
written by a model, so the phrase may be in no document at all.

The added line comes first, so its hit also hides the real one. A phrase in a summary can match every
chunk of that document and fill the page.

## What we have

| Fact | Where |
|---|---|
| The line is built here | `src/lib/ingestion/structured-chunker.ts:126-136`, `src/lib/ingestion/langchain-text-chunker.ts:154-162` |
| It is put on the chunk here | `structured-chunker.ts:175`, `:189`, `:215`, `:276` |
| The summary comes from a model | `src/lib/ingestion/ingestion-pipeline.ts:712-724` |
| The scan tests the raw row text and keeps the first hit | `src/lib/mcp/tools/scan-for-pattern.ts:907-908`, `:1289-1301` |
| One route already removes the line, but stops at the first `]` | `src/app/api/admin/readiness-backfill/route.ts:156-159` |

Local copy: 37,875 of 40,837 chunks have the line, and 12,353 of those hold a summary. For one common word,
12,936 of 22,010 chunks hold it only in the added line.

Whether this changed the field report's counts is not known.

## Approach

Say where the match is. Prefer the match in the page text.

## Work

| # | Item | Status |
|---|---|---|
| 1 | One shared helper that splits a chunk into the added line and the page text. In the local copy the added line is always a single line. Write down the rule for its end, and test a summary that holds a `]`. | ✅ `splitContextLine` in `src/lib/ingestion/context-line.ts`. The line opens with `[Case: `, `[Filing: ` or `[Summary: ` and ends at the first `]` that an empty line follows. This splits all 37,875 local lines. None of them holds an inner `]` or a line break. |
| 2 | Add `matchIn: 'page' \| 'context'` to each row. If both match, use the page hit for `match`. | ✅ A match that runs over the end of the added line is `context`. |
| 3 | Warn when a row matched only in the added line. | ✅ It gives the number of such rows on the page. |
| 4 | Use the helper in the readiness route too. | ✅ `stripChunkArtifacts` in `readiness/page-score.ts` has the same fault. It is not changed: it sets scores at ingest, and no local summary holds a `]`. |
| 5 | Tell callers in the tool description and in `skills/soundsuite-mcp/SKILL.md`: count only `page` hits as a quotation. | ✅ |

## Risks

- **Do not drop the context rows without a decision.** The dashboard uses this tool, and its results would
  change.
- A repeated section heading is not the added line. It is real text from the document. Do not mark it as
  `context`.
- Old rows do not store the length of the added line. A column for it can come later.

## Acceptance

| Check | Expected | Before this task |
|---|---|---|
| Two synthetic pages share a summary with "amber ledger". Only page 1 has "violet harbor" in its text. Scan for both | Page 1 names "violet harbor" as `page`. Page 2 names "amber ledger" as `context`, with a warning | Fails: both pages name "amber ledger" |
| A summary that holds a `]` | The split is still right | Fails in the readiness route |
| A scan with hits only in page text | Same rows as today, plus `matchIn` | — |

All rows pass now: `scan-for-pattern-match-in.test.ts` and `context-line.test.ts`.

**Found in the review:** ingest puts the highlights and comments of a PDF in front of the added line. In such a chunk
the helper found no added line, so a match in a comment or in the summary was `page`, and `verify_citation` said
`verified`. The helper now takes `annotations` of the row and splits both off. If the text does
not start with the markers of its annotations, `verify_citation` does not use that chunk. No row of the local copy has an
annotation; the server was not checked. The readiness route does not send `annotations`, so it still counts a comment as
page text.

## Out of scope

- Removing the added line from the index. That needs a re-index and can change ranking.
