# Read the file stamp on the pages where it is

**Status:** Proposed. *The page-text counts are diagnosed, not verified.* · **Effort:** M · **Priority:** P1 · **Created:** 2026-12-24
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

One reader measured the local data. A checker was refused the same read, so treat these as one person's
count:

- 35 filings show a stamp in the full page text. The scan's text shows one in 5. It misses 31 of the 35.
- Reading by place gave a date for 21 of 55 filings that had none.
- In 3 of 10 filings with both, the page 1 date and the e-filing date differ, by 8 to 60 days.

## Approach

Read the stored page text, not the model's pieces, and look only where each kind of date belongs:

| Source, best first | Pages | Confidence |
|---|---|---|
| Court stamp | 1 and 2 | High |
| E-filing header | 1 and 2 | Medium |
| E-filing receipt, "submitted" time | Last 3 | Low if there is no court stamp |

Never use the certificate of service date or the signature date as `filedOn`. If two sources disagree,
return `conflict` with both. Do not choose.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Find where the page text is stored and how to read it by page. The reader named `PageCache`; this writer did not open it. | ☐ |
| 2 | Repeat the three counts above, as numbers only. If the scan misses far fewer stamps than stated, lower this task's priority. | ☐ |
| 3 | Move the date rules to page text, by place. | ☐ |
| 4 | For the two record types, read pages 1 and 2 only. These volumes hold stamps of other filings. | ☐ |
| 5 | Accept a stamp that names the court without THE, for example "FILED IN 1st COURT OF EXAMPLES 1/2/2020". | ☐ |
| 6 | Read `signedOn` from the last pages too. | ☐ |
| 7 | Replace the fixed names in the stamp rules with a general rule (plan, question 8). | ☐ |
| 8 | Correct the comment at `fill-haystack-tags/route.ts:513-517`. | ☐ |

## Risks

- **A wider search finds wrong dates.** On full text, the reader's test disagreed with the stored date
  in 8 of 19 filings, and 5 of those 8 were record volumes. That is why the rules go by place.
- **Page text may be missing** for documents that were indexed long ago. Return `no-text`.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| Invented 80-piece filing with a receipt on the last page | `filedOn` proposed as low, with no model call | Fails |
| Invented record volume with another filing's stamp on page 40 | That date is not proposed | Must hold after the change |
| Invented page with only a certificate of service | `missing` | Must hold after the change |
| Stamp and receipt with different dates | `conflict`, with both shown | Fails |
| "FILED IN 1st COURT OF EXAMPLES 1/2/2020" | 2020-01-02 | Fails |

## Out of scope

- Any bulk write of dates. Each date stays a proposal until a person accepts it.
