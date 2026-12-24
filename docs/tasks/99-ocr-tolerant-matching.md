# An opt-in match that forgives OCR spacing and hyphens

**Status:** Done (2026-12-24, not deployed) · **Effort:** M · **Priority:** P2 · **Created:** 2026-12-24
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
| 1 | Allow a label (`Q`, `A`, or a speaker) or a full stop after a line number. | ✅ `tolerantSource` in `src/lib/mcp/text-match.ts`. |
| 2 | Join a word split by a hyphen and a line break. | ✅ Hidden characters in a word too. |
| 3 | Ignore spaces around punctuation. | ✅ |
| 4 | Always use a full scan in this mode. Keywords no longer cover the matches. | ✅ A regex, `mode: "keyword"` and `linePermissive: false` are refused with this option. |
| 5 | On a zero, list the rules that were tried. | ✅ In `warnings[]`, for `pattern` and `patterns`. |
| 6 | Use the same rules for `near-match` in [task 91](./91-verify-citation.md). | ✅ `verify_citation` uses the same function in a looser form: there the punctuation can differ too. |

## Risks

- **A tolerant hit does not prove the exact quotation.** It must never read as `verified`.
- Crossing a speaker label can join the words of two people. Say so in the warning.
- Keep at least one separator between words. `the court` must not match `thecourt`.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| One synthetic chunk for each of the first three forms, with `ocrTolerant` | Found, marked `tolerant` | Passes since item 1 |
| The same without it | Same result as today | Passes; must stay so |
| `the court` against `thecourt`, both modes | No match | Passes; must stay so |

`patterns` gives the exact rows first and counts the others in `tolerantCount`. `fields` cannot remove
`matchKind`.

Local copy, phrases typed the way a person would: 40 of each form, first without the option and then with it. Label:
0 and 40. Space before punctuation: 8 and 40. Split word: 1 and 40. Most local labels have no full stop
(`12  Q beta`), so the rule takes both. 50 phrases over 40,837 chunks took up to 5 seconds, and 3.2 without
the option.

## Out of scope

- Letter mistakes such as `rn` for `m`. They need a distance measure and give false hits.
