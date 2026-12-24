# Read the file stamp on the pages where it is

**Status:** Done 2026-12-24. Only the names in the clerk rule and the prompt are left (item 7) · **Effort:** M · **Priority:** P1 · **Created:** 2026-12-24
**Plan:** [`../PLAN-case-tags-and-persona-picker.md`](../PLAN-case-tags-and-persona-picker.md)
**Depends on:** [72](./72-one-filed-date.md), [76](./76-tag-status-for-the-case.md)

Counts, field names and code citations only. No case data.

## Problem

Tag-fill often finds no `filedOn` although the document shows a stamp. A comment in the code says the
search covers the full document. It does not. It gets the short text that was picked for the model.

## What we have

| Fact | Where |
|---|---|
| The comment says "FULL document" | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:513-517` |
| The text is at most 12 pieces and about 6,000 characters | `src/lib/tag-fill/extractor.ts:180-185`, `:226-233` |
| Those come from at most 60 stored pieces, in no set order | `src/lib/tag-fill/extractor.ts:191`, `src/lib/vector/vector-store.ts:779-783` |
| Only the document with the most pages is read | `src/lib/tag-fill/extractor.ts:142-158` |
| The "FILED IN" rule needs the word THE after it | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:525` |
| The first match wins, wherever it is | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:544-555` |
| The `signedOn` rule reads the first 4 pieces only | `src/lib/tag-fill/extractor.ts:654` |

Counted again on the local data (94 filings, 92 with a document), read-only:

- 35 filings show a date with the old rules on the full page text. The scan's text shows 5. It misses 31
  of the 35. The first count was right.
- Reading by place gives one date for 14 of 58 filings that have none, and two dates for 1 more. The old
  scan gave 2. The first count said 21 of 55.
- Where a stamp and a receipt both exist (10 filings), the submitted time is the stamp's day in all 10. The
  first count said that 3 of 10 differ. That does not hold.
- The receipt also has a "Status as of" date. That is the delivery status. It is 1 to 6 days later in 11
  of 28 filings. The old rules could take it as the filed date. The new rules do not.
- Of 18 stored dates that the new rules can check, 17 agree. The other one is a "Status as of" date.
- No local filing has an e-filing header with a date. That rule has only invented tests.
- `signedOn`: the rules find nothing in the 11 local orders, on the first or the last pages.

## Approach

Read the stored page text, not the model's pieces, and look only where each kind of date belongs:

| Source, best first | Pages | Confidence |
|---|---|---|
| Court stamp | 1 and 2 | High |
| E-filing header | 1 and 2 | Medium |
| E-filing receipt, "submitted" time | Last 3 | Low |

Never use the certificate of service date or the signature date as `filedOn`. If two sources disagree,
return `conflict` with both. Do not choose. When the user has stored one of the two, it is `confirmed`.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Find where the page text is stored and how to read it by page. `PageCache`, one row per page. Ingest deletes the rows with no saved structure (`ingestion-pipeline.ts`, `clearCheckpoint`), so the indexed chunks of the same page fill in. | ☑ |
| 2 | Repeat the three counts above, as numbers only. If the scan misses far fewer stamps than stated, lower this task's priority. The counts are above. | ☑ |
| 3 | Move the date rules to page text, by place. In `src/lib/tag-fill/filed-on.ts`. | ☑ |
| 4 | For the two record types, read pages 1 and 2 only. These volumes hold stamps of other filings. | ☑ |
| 5 | Accept a stamp that names the court without THE, for example "FILED IN 1st COURT OF EXAMPLES 1/2/2020". | ☑ |
| 6 | Read `signedOn` from the last pages too, one page at a time. | ☑ |
| 7 | Replace the fixed names in the stamp rules with a general rule (plan, question 8). Done for the date rule. The clerk rule, its tests and the prompt still hold names; they wait for the answer to question 8. | Partly |
| 8 | Correct the comment at `fill-haystack-tags/route.ts:513-517`. | ☑ |

## Risks

- **A wider search finds wrong dates.** On full text, the reader's test disagreed with the stored date
  in 8 of 19 filings, and 5 of those 8 were record volumes. That is why the rules go by place.
- **Page text may be missing.** The chunks of that page fill in. With neither, the answer is `no-text`.
- **`Filing.filingDate` still comes first** when the tag is empty, so a stamp is not compared with it.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| Invented 80-piece filing with a receipt on the last page | `filedOn` proposed as low, with no model call | Passes |
| Invented record volume with another filing's stamp on page 40 | That date is not proposed | Passes |
| Invented page with only a certificate of service | `missing` | Passes |
| Stamp and receipt with different dates | `conflict`, with both shown | Passes |
| "FILED IN 1st COURT OF EXAMPLES 1/2/2020" | 2020-01-02 | Passes |

## Out of scope

- Any bulk write of dates. Each date stays a proposal until a person accepts it.
