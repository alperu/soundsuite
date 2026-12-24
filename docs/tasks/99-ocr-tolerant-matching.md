# An opt-in match that forgives OCR spacing and hyphens

**Status:** Proposed · **Effort:** M · **Priority:** P2 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md), recommendation 7
**Depends on:** [`90-shared-quote-and-page-text.md`](./90-shared-quote-and-page-text.md)

Counts, field names and code citations only. No case data. Examples are invented.

## Problem

Tasks [17](./17-line-number-tolerant-matching.md) and [18](./18-query-time-text-folding.md) cover quotes, dashes,
accents, and one line number at a space. A quotation can still miss for small reasons.

| Form | Example | Local chunks that hold it |
|---|---|---|
| Space before punctuation | `the order , dated` | 864 |
| A speaker label after a line number | `alpha`, new line, `12 Q. beta` | 739 |
| A word split at a line end | `fore-`, new line, `closed` | 207 |
| A hyphen, then a space | `well- known` | 148 |
| Soft hyphens and hidden spaces | — | 4 |

All were missed in synthetic tests. The counts are approximate: a review count with slightly different rules gave
977, 407 (`Q` and `A` only), 204, 141 and 4. They show how common a form is, not how many quotations it hid. None
of the field report's misses is shown to come from this.

## What we have

| Fact | Where |
|---|---|
| Folding, with a map back to the raw text | `src/lib/mcp/tools/scan-for-pattern.ts:403-452` |
| A space may hold one number and no label | `scan-for-pattern.ts:465` |

## Approach

Add `ocrTolerant: true`, for plain phrases only. Try the exact match first. Mark every row `matchKind: 'exact'` or
`'tolerant'`, and return the raw text.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Allow a label (`Q`, `A`, or a speaker) or a full stop after a line number. | ☐ |
| 2 | Join a word split by a hyphen and a line break. | ☐ |
| 3 | Ignore spaces around punctuation. | ☐ |
| 4 | Always use a full scan in this mode. Keywords no longer cover the matches. | ☐ |
| 5 | On a zero, list the rules that were tried. | ☐ |
| 6 | Use the same rules for `near-match` in [task 91](./91-verify-citation.md). | ☐ |

## Risks

- **A tolerant hit does not prove the exact quotation.** It must never read as `verified`.
- Crossing a speaker label can join the words of two people. Say so in the warning.
- Keep at least one separator between words. `the court` must not match `thecourt`.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| One synthetic chunk for each of the first three forms, with `ocrTolerant` | Found, marked `tolerant` | Fails |
| The same without it | Same result as today | Passes; must stay so |
| `the court` against `thecourt`, both modes | No match | Passes; must stay so |

## Out of scope

- Letter mistakes such as `rn` for `m`. They need a distance measure and give false hits.
