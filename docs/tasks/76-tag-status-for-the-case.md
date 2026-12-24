# Show a status for every tag in the case

**Status:** Proposed · **Effort:** M · **Priority:** P0 · **Created:** 2026-12-24
**Plan:** [`../PLAN-case-tags-and-persona-picker.md`](../PLAN-case-tags-and-persona-picker.md)
**Depends on:** [72](./72-one-filed-date.md), [75](./75-refuse-a-stale-apply.md)

Counts, field names and code citations only. No case data.

## Problem

The user expects the button to check `filedOn` and every other tag in the case. Today it goes through
every filing but asks about 8 tags. It returns proposals only. If a tag is not in the list, the user
cannot tell whether it is already right, was not found, was never checked, or failed.

"Scanned 19 filings" does not answer this. The page sets that number before it sends the first request.

## What we have

| Fact | Where |
|---|---|
| The default fields: nine in the list, minus `fileRef` | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:42-52`, `:191` |
| The page sends no field list, so the default applies | `src/app/case-management/[caseNumber]/page.tsx:1319` |
| "Scanned" is set before the first request | `src/app/case-management/[caseNumber]/page.tsx:1300` |
| Failed requests only add to a count | `src/app/case-management/[caseNumber]/page.tsx:1328-1333` |
| The run counts as a success if it has one proposal, even with errors | `src/app/case-management/[caseNumber]/page.tsx:1335` |
| The panel does not open when there are no proposals | `src/app/case-management/[caseNumber]/page.tsx:2248` |
| Each answer replaces the whole list, so a row that the user deletes during a run comes back, and a closed panel opens again | `src/app/case-management/[caseNumber]/page.tsx:1325-1326` |
| The tag list for each filing type exists | `src/components/case/tag-spec.ts:446` |

Six different causes give the same silence today:

| Cause | Where |
|---|---|
| The value equals the stored one | `fill-haystack-tags/route.ts:651`, `:748-751` |
| No text for the filing | `fill-haystack-tags/route.ts:712-716` |
| The model gave no date, or one in another format | `fill-haystack-tags/route.ts:775-776`, `src/lib/tag-fill/extractor.ts:601-620` |
| The model failed | `fill-haystack-tags/route.ts:725-726`, `extractor.ts:408-413` |
| The search index did not open | `fill-haystack-tags/route.ts:400-405` |
| Reading the text failed and gave an empty list | `extractor.ts:237-239`, `src/lib/vector/vector-store.ts:785-787` |

One reader counted 1,492 pairs of filing and editable tag in the local data. The scan covers 644 of them.
Nobody repeated that count. 2 of 94 local filings have no document.

## Approach

Add two things to the dry-run of the route we have:

- **`checks`** in the answer: `{ filingId, kind, tag, status, reason, currentValue }`, with the statuses
  from the plan.
- **`rulesOnly: true`** in the request. This mode calls no model and writes nothing.

The button first sends one `rulesOnly` request for the whole case and shows the result at once. A second
button, "Look for N open tags", then runs the model, one filing at a time as today, and only for filings
with open tags that the model can answer.

In the first version, `rulesOnly` reads stored rows and runs the date rules. That already answers "what
is set and what is missing".

## Work

| # | Item | Status |
|---|---|---|
| 1 | Build the tag list from `TAG_SPEC_BY_KIND` for each filing. Leave out read-only tags, internal tags and unset markers. | ☐ |
| 2 | Add the case record's own tags as set or missing. | ☐ |
| 3 | Say for each tag how it can be checked: by rule, by model, or not at all. A tag with neither is `not-checked`, not `missing`. | ☐ |
| 4 | Return a status and a reason for each pair, for all six causes above. Do not ask for a tag that the filing type does not have. | ☐ |
| 5 | `rulesOnly`: no model, no action log rows. Today's dry-run writes log rows (`fill-haystack-tags/route.ts:387-390`, `:428-438`). | ☐ |
| 6 | `rulesOnly` must work with no model set up. Today a dry-run returns an error then (`fill-haystack-tags/route.ts:200-208`). | ☐ |
| 7 | Remove the limit of 50 filings (`extractor.ts:121`). The scan must cover the whole case in one request. | ☐ |
| 8 | Panel: open even with no proposals. Group by filing. Show conflicts, proposals and errors first. Fold the rest. Filter by status and by tag. | ☐ |
| 9 | Panel summary: filings read, with no text, with errors; tags set, missing, proposed, in conflict, not checked. | ☐ |
| 10 | Leave conflicts out of the select-all checkbox and "High confidence only". | ☐ |
| 11 | Add Cancel to the model run. A deleted row stays deleted, and a closed panel stays closed, while the run goes on. | ☐ |
| 12 | Correct the button's help text. It names 6 of the 8 fields (`[caseNumber]/page.tsx:1924`). | ☐ |

## Risks

- **The list is long.** Fold it by default.
- **`set` does not mean "right".** Label it "Set, not compared". Use `confirmed` only when a rule found
  the same value in the document.
- **Do not promise a run time for the model step.** The local log has 21 starts and 10 finishes, by one
  checker's count. Nobody knows what happened to the other 11.
- **`tag-spec.ts` sits with the page code.** Check that the server can load it alone.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| Invented case: one motion, one notice, one order | One status for each listed tag of each type. No status for a tag that the type lacks. | Fails |
| Status totals | Add up to the number of rows | Fails |
| Fake each of the six causes | Six different reasons | Fails |
| `rulesOnly` run | No model call, no tag, person or log row written | Fails: no such mode |
| `rulesOnly` run with no model set up | Returns the statuses | Fails: returns 400 |
| Three filings: one proposal, one complete, one request error | Three rows with three states. The panel does not say "3 scanned". | Fails |
| Delete a row while the model run goes on | It does not come back with the next answer | Fails |
| 60 filings | All 60 appear | Fails |
| Case with nothing to propose | The panel opens and says so | Fails |

## Out of scope

- Finding more dates (task 77) and proposing "Filed by" (task 78).
- Saving results between runs, so that an unchanged document is not read again. Worth doing if the model
  step proves slow.
