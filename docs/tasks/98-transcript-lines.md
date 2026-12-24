# Page and line for a transcript hit

**Status:** Items 1 to 3 done (2026-12-24, not deployed). Items 4, 5 and 6 need the user. Item 7 is open · **Effort:** M · **Priority:** P2 (item 1: P1) · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md), recommendation 6
**Depends on:** nothing. Shares code with [`28-server-side-speaker-attribution.md`](./28-server-side-speaker-attribution.md)

Counts, field names and code citations only. No case data.

## Problem

A transcript citation names a page and lines. The row gives a PDF page and no line field. The caller must read
the lines out of the text.

The tool does put a line range in the citation string. That range covers the **chunk**, not the phrase. It can
also be wrong: a page number at the top of a page can be read as a line number.

## What we have

| Fact | Where |
|---|---|
| Ingest stores a range for the whole chunk, after a check for page numbers | `src/lib/ingestion/ingestion-pipeline.ts:1108-1115` |
| With no stored range, the scan works it out again, with the same check since item 1 | `src/lib/citations/record-citation-input.ts` |
| The row has no line field | `src/lib/mcp/tools/scan-for-pattern.ts:1327-1354` |
| `page` is the PDF page | `src/lib/ingestion/pdf-parser.ts:694-700` |
| A scan over all cases uses a plain citation with no lines | `scan-for-pattern.ts:1263-1266` |

Local copy: 959 of 12,457 transcript chunks have a stored range, and 355 of those cover 20 lines or more. So the
stored range cannot confirm "lines 10 to 14". On the served store, one row on PDF page 1 came back as line 1.

## Approach

Stop the false line first (done, item 1). Then find the printed numbers around the match itself. If they are not clear, return
no line. **A wrong line is worse than no line.**

## Work

| # | Item | Status |
|---|---|---|
| 1 | Put the page-number check in one shared function, and use it in the scan too. | ✅ `detectTranscriptLines` in `src/lib/citations/line-number-detector.ts`. Ingest and the three tools use it. Done with [task 101](./101-lock-rr-and-cr-citations.md). |
| 2 | Add `matchLineStart` and `matchLineEnd`, read from the printed numbers around the match. Leave them out when unclear. Never return 0. | ✅ `linesOfMatch` in `line-number-detector.ts`. The number must stand on the same line, before the words. Only for a Reporter's Record. `patterns` gives each phrase its own lines. |
| 3 | Add `lineBasis`, so a caller knows where the lines came from. | ✅ One value today: `printed-numbers`. |
| 4 | Build citations from the cases of the returned rows, so a scan over all cases can show lines. The code comments call today's form intended, so agree on this first. | ☐ |
| 5 | Check by eye, outside the repo, the 3 local volumes whose printed page seems to differ from the PDF page. If they do, their citations are wrong now. Fix that first. | ☐ |
| 6 | Only after item 5: add `transcriptPage`, with a mark that says printed or worked out. | ☐ |
| 7 | Later: use the stored page structure for pages with no printed numbers in the chunk. | ☐ |

Local copy: 826 of 12,457 transcript chunks can give a line. In a sample of 64,736 words, 7,031 got one, and
each agreed with the number at the start of its line. Most chunks hold no printed numbers, so most rows have
no line. Item 7 is what would change that. The citation does not use these fields.

## Risks

- The same words can appear twice on a page. With no printed numbers, return no line.
- The printed page is known for only part of the store. 573 of 1,443 local pages show no lone number. Do not
  present a worked-out page as a printed one.
- Old documents may need a new parse before more lines appear.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| A synthetic chunk with lines 1 to 25, phrase on lines 10 and 11 | 10 and 11 | Passes since item 2 |
| A phrase that appears twice, with no printed numbers | No line fields | Passes |
| PDF page 7, no stored range, text starts with `7` and two or more spaces | No line in the citation | Passes since item 1 |
| A scan over all cases, with a mock case set to Texas | Same citation as the scoped scan | Fails: file name and page only |

The last check needs a mock case that has a state. Without one, both forms look the same and prove nothing.

## Out of scope

- Line checks in `verify_citation`. They can use item 2 later.
- A filter by printed page.
