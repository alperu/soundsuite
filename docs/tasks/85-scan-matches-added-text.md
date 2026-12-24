# The scan matches text that the indexer added

**Status:** Proposed · **Effort:** S · **Priority:** P0 · **Created:** 2026-12-24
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
| 1 | One shared helper that splits a chunk into the added line and the page text. In the local copy the added line is always a single line. Write down the rule for its end, and test a summary that holds a `]`. | ☐ |
| 2 | Add `matchIn: 'page' \| 'context'` to each row. If both match, use the page hit for `match`. | ☐ |
| 3 | Warn when a row matched only in the added line. | ☐ |
| 4 | Use the helper in the readiness route too. | ☐ |
| 5 | Tell callers in the tool description and in `skills/soundsuite-mcp/SKILL.md`: count only `page` hits as a quotation. | ☐ |

## Risks

- **Do not drop the context rows without a decision.** The dashboard uses this tool, and its results would
  change.
- A repeated section heading is not the added line. It is real text from the document. Do not mark it as
  `context`.
- Old rows do not store the length of the added line. A column for it can come later.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| Two synthetic pages share a summary with "amber ledger". Only page 1 has "violet harbor" in its text. Scan for both | Page 1 names "violet harbor" as `page`. Page 2 names "amber ledger" as `context`, with a warning | Fails: both pages name "amber ledger" |
| A summary that holds a `]` | The split is still right | Fails in the readiness route |
| A scan with hits only in page text | Same rows as today, plus `matchIn` | — |

## Out of scope

- Removing the added line from the index. That needs a re-index and can change ranking.
