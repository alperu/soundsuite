# The small "Fill Haystack Tags" button on a file row saves nothing

**Status:** Done 2026-12-24 · **Effort:** XS · **Priority:** P1 · **Created:** 2026-12-24
**Plan:** [`../PLAN-case-tags-and-persona-picker.md`](../PLAN-case-tags-and-persona-picker.md)
**Depends on:** nothing

Counts, field names and code citations only. No case data.

## Problem

Each file row has a small button that fills tags for one filing. It asks for proposals, then tries to
apply all of them with no review. It leaves out the proposed values, so the server refuses every one.
The user waits for the model and gets nothing.

## What we have

| Fact | Where |
|---|---|
| The button | `src/app/case-management/[caseNumber]/page.tsx:1777-1793` |
| It sends only the filing id and the field name | `src/app/case-management/[caseNumber]/page.tsx:1386-1391` |
| The server refuses an entry with no value and no person | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:291-298` |
| The filing page has the right pattern: it opens the review panel | `src/app/case-management/[caseNumber]/[filingSlug]/page.tsx:545-567` |

The local log has no `failed` tag-fill rows, so it is likely that nobody has pressed this button here.

## Approach

Open the review panel with that one filing's proposals. Do not repair the "apply all" step. A person
must see a proposal before it is saved.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Replace the apply call with "show these proposals in the panel". Keep saved proposals of other filings, as the filing page does. | ✅ The tag-fill code of the page is now the hook `src/components/case/use-tag-fill.ts`, so tests can run it |
| 2 | If there are no proposals, say so in the log line, as today. | ✅ |
| 3 | Correct the comment above the function (`[caseNumber]/page.tsx:1354-1356`). | ✅ |
| 4 | Fix two type errors in this function: `'done'` is not an allowed log status (`[caseNumber]/page.tsx:1382`, `:1404`, against `:23`). | ✅ |
| 5 | On the filing page, correct "scanned N chunk(s)". The number counts filings (`[filingSlug]/page.tsx:529`, `:537-538`). | ✅ |

## Risks

- The panel may already show proposals from a full run. Add to them. Do not replace them.

## Acceptance

| Check | Expected | Now |
|---|---|---|
| Press the button on an invented filing with two fake proposals | The panel opens with two rows, and no apply request goes out | Passes; was a failure |
| The panel already shows another filing's rows | Both sets show | Passes; was a failure |

## Out of scope

- The status list (task 76).
