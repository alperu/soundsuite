# One filed date, and no proposal for a date that is already right

**Status:** Done 2026-12-24; the server count is open · **Effort:** S–M · **Priority:** P0 · **Created:** 2026-12-24
**Plan:** [`../PLAN-case-tags-and-persona-picker.md`](../PLAN-case-tags-and-persona-picker.md)
**Depends on:** nothing. **Must ship before** [task 73](./73-add-form-filed-by-and-filed-on.md).

Counts, field names and code citations only. No case data.

## Problem

The filed date lives in two places: the column `Filing.filingDate` and the tag `filedOn`. The tag panel
changes only the tag. The scope graph and tag-fill read the column first. So after a user corrects the
date, two parts of the app still use the old one.

Worse, tag-fill can then propose the old date with confidence "high". "High confidence only" would then
select the wrong date.

## What we have

| Fact | Where |
|---|---|
| The tag save never touches `filingDate` | `src/lib/haystack/commit.ts:379-457` |
| The scope graph prefers the column | `src/lib/scope/scope-graph-data.ts:171-173` |
| Tag-fill returns the column first, as "high", and then does not read the stamp | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:496-508` |
| A script fills the column from the tag, so the column does not prove the tag | `scripts/backfill-filing-date.ts:39-42`, `:60-63` |
| If the date found equals the stored one, `filedOn` stays on the model's list | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:651-663` |
| `signedOn` has the same fault | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:673-685` |
| A person proposal is never compared with the stored person | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:748`, `:690-710` |
| The compare function fails for a `Date` against text with the same day | `src/lib/tag-fill/extractor.ts:558-581` |
| On a Clerk's Record, `filedOn` is a date column | `src/lib/haystack/commit.ts:65` |

Local data: 34 of 94 filings have `filingDate`. Two Clerk's Records have their own `filedOn`, and
`filingDate` is empty on both. The scope graph reads the tags of motions and attachments only
(`src/lib/scope/scope-graph-data.ts:135-143`), so it shows no date for those two.

## Approach

**One write path.** When a save changes `filedOn`, `commitEntity` also sets `Filing.filingDate` in the
same transaction. Clearing one clears the other. The filing routes that accept `filingDate` use the
same helper.

**Compare first, then decide.** A found value equal to the stored one means "nothing to do". Drop that
field from the model's list as well.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Add one helper that writes both values, as a day without a time. Call it from `commitEntity`. | ✅ `src/lib/filings/filed-date.ts`, with the day rules in `src/lib/filings/day.ts` |
| 2 | Sync only when the saved row is the filing's own type. Each attachment also has a hidden Motion row with the same id (`src/lib/haystack/ensure-filing.ts:147-154`). A save on that row must not change the date. | ✅ |
| 3 | Use the helper in the filing POST and PATCH routes when they get `filingDate`. | ✅ PATCH also writes `filedOn` on the row. POST writes the day only, because no row exists yet. Both answer 400 for text that is not a date |
| 4 | In tag-fill, stop using `filingDate` as proof when the tag is set. Use it only when the tag is empty, and call it "medium". | ✅ |
| 5 | Move the "remove from the model's list" line out of the "not equal" branch, for `filedOn` and `signedOn`. | ✅ |
| 6 | Compare dates by day, whatever their shape. | ✅ |
| 7 | Compare a proposed person by the id of the matched person, for the model's proposals and the clerk rule. | ✅ The stored value is now read from the tag first, then the column, as the panel does |
| 8 | Correct two comments that say `filingDate` is empty everywhere (`connectivity.ts:103`, `scope-graph-data.ts:132`). | ✅ |
| 9 | Do not empty the date column for text that is not a date. | ✅ Found in review. The save of a Clerk's Record cleared the column and left `filingDate`. It now answers with an error |

## Risks

- **Do not rewrite old rows here.** First count, read-only, how many rows disagree on the server. The
  user then decides. Local count: all 34 filings with `filingDate` also have the tag, and none
  disagree. The server count is still open.
- **Time zones.** Store and compare the day only, or a date can move by one. The filing page and the search
  picker now show the stored day.

## Acceptance

| Check | Expected | Now |
|---|---|---|
| Save `filedOn` = 2020-01-02 on an invented motion, notice, Clerk's Record and Reporter's Record | The tag or column, `filingDate` and the scope graph all show 2020-01-02 | Passes; was a failure |
| Correct the tag, then run the date rule | The old date is not proposed | Passes; was a failure |
| Rule finds the stored date | No proposal, and `filedOn` is not sent to the model | Passes; was a failure |
| Stored `Date` against the same day as text | Equal | Passes; was a failure |
| Stored judge equals the matched person | No proposal | Passes; was a failure |

Tests: `commit-filed-on.test.ts`, `dry-run.test.ts`, `values-equal.test.ts`, `day.test.ts`. The model is a fake.

## Out of scope

- Reading the stamp from more of the document (task 77).
- Search by filed date (task 80).
