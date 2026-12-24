# Tag-fill must not overwrite a value that changed after the scan

**Status:** Done 2026-12-24 · **Effort:** S · **Priority:** P0 · **Created:** 2026-12-24
**Plan:** [`../PLAN-case-tags-and-persona-picker.md`](../PLAN-case-tags-and-persona-picker.md)
**Depends on:** [72](./72-one-filed-date.md) (the compare function)
**Related:** [`../PLAN-haystack-mcp-agentic-etl.md`](../PLAN-haystack-mcp-agentic-etl.md) §7, rule 4

Counts, field names and code citations only. No case data.

## Problem

The page keeps proposals in the browser, so a user can apply them days later. If someone corrected the
tag by hand in between, the apply replaces the correction and gives no warning. Undo has the same
fault: it writes the old value back over any later edit.

If part of an apply fails, the user is not told which part.

## What we have

| Fact | Where |
|---|---|
| Proposals are kept in the browser | `src/app/case-management/[caseNumber]/page.tsx:591-604` |
| Apply reads the stored value, but uses it only for the log | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:280-282` |
| The request has a place for the value the user saw. The server does not use it. | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:83-85` |
| Undo writes the old value with no check | `src/app/api/cases/[id]/fill-haystack-tags/revert/route.ts:141-148` |
| A rejected entry only reaches the server log or the action log | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:270-278`, `:291-298` |
| The filing list stops at 50, so an apply for more filings drops some | `src/lib/tag-fill/extractor.ts:118-122` |

In the panel (`src/components/case/tag-fill-review-panel.tsx`):

- It already sends the value the user saw (`:333`).
- After an apply it passes on only a count and then closes (`:356-364`).
- "Recent changes" asks for 50 log rows (`:378`) and drops the rows with no field name (`:168`). Each
  scanned filing writes two such rows (`fill-haystack-tags/route.ts:387-390`, `:428-438`), so a few
  scans can push real changes out of view.

Local log: 61 committed tag fills. 51 have details that can be read. 19 of those 51 replaced a value that
was already there. The log does not say whether a person had typed it.

## Approach

Before a write, compare the stored value with the value the user saw. If they differ, write nothing and
return `changed-since-scan`. Undo does the same with the value that the apply wrote.

Return one result for each entry. Keep the panel open when any entry fails, and name it.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Add the check to apply. Compare dates by day and people by id. | ✅ `unchangedSince` in `src/lib/tag-fill/extractor.ts`. The route reads the row again before each entry, and before it makes a person |
| 2 | If the stored tag has a value and the request does not say what the user saw, refuse it. | ✅ |
| 3 | Add the check to undo, against `afterValue` in the log row. | ✅ The answer is 409 `changed_since_apply`. Undo of `filedOn` also puts back a filing date that had no tag |
| 4 | Return `results: [{ filingId, field, status, reason }]`. Keep `applied` for the callers that read it. | ✅ |
| 5 | Panel: keep failed rows on screen with the reason. | ✅ Saved rows leave the stored batch |
| 6 | Load all filings that an apply names, not the first 50. | ✅ |
| 7 | "Recent changes": ask the server for `committed` and `reverted` rows only. The log route takes one `status` today (`src/app/api/admin/action-logs/route.ts:22`, `:30`), so let it take a list. Undo sets `reverted` (`src/app/api/cases/[id]/fill-haystack-tags/revert/route.ts:160-166`). | ✅ |
| 8 | Never link a person who was merged or deleted after the scan. | ✅ Found in review. Apply answers `person-not-found` for every person tag. Undo answers 409 `person_not_found` |
| 9 | Undo on the row of the type that the filing has now. | ✅ Found in review. After a change of type, undo wrote the old row, did not check the new one, and could move the filed date |
| 10 | "Create new" for one name on two or more filings makes one person. | ✅ Found in review. It made one person for each row |

## Risks

- **Someone can still change the tag between the check and the save.** With one user this is rare. The save function opens its own
  transaction, so the check stays outside it. It runs right before the save.
- **"Recent changes" needs admin access** (`action-logs/route.ts:15-16`). Do not loosen that here.

## Acceptance

| Check | Expected | Now |
|---|---|---|
| Scan, change the tag by hand, then apply | The hand-made value stays. The result says `changed-since-scan`. | Passes; was a failure |
| Apply, change the tag by hand, then undo | The hand-made value stays | Passes; was a failure |
| Clerk's Record: stored date equals the date the user saw | The apply is allowed | Passes |
| Apply 3 entries, 1 of them bad | Two saved. The third is named with its reason. | Passes; was a failure |
| Apply for 60 invented filings | 60 results | Passes; was a failure |
| One applied change, one undone change, then three scans of 19 invented filings | "Recent changes" still lists both | Passes; was a failure |

## Out of scope

- Storing who set each tag, a person or a model. That needs a storage choice and the user's approval.
  Until then, treat a value of unknown origin as a person's.
