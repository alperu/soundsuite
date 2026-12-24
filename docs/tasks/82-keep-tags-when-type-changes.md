# Changing a filing's type must keep its tags

**Status:** Proposed. *Read in code, not run.* · **Effort:** S–M · **Priority:** P2 · **Created:** 2026-12-24
**Plan:** [`../PLAN-case-tags-and-persona-picker.md`](../PLAN-case-tags-and-persona-picker.md)
**Depends on:** [71](./71-filed-by-slot-and-ref-names.md)

Counts, field names and code citations only. No case data.

## Problem

Motions, attachments and the two record types keep their tags in different tables. When the user changes
a filing from Motion to Notice, the app changes only the type. The panel then reads the other table, and
the tags seem to be gone. "Filed by" would go with them.

Detection can guess the wrong type at Add, so users do change it.

## What we have

| Fact | Where |
|---|---|
| The edit route changes the filing row only | `src/app/api/cases/[id]/filings/[filingId]/route.ts:233-240` |
| The Edit dialog then saves volume and supplemental to the new type's table | `src/app/case-management/layout.tsx:612-638` |
| Nothing in that dialog reads the old tags | `src/app/case-management/layout.tsx:595-650` |
| The type decides the table | `src/lib/filings/classify-entity-kind.ts:62-81` |
| The panel makes an empty row in the new table on first read | `src/app/api/haystack/[op]/route.ts:376-391` |

## Diagnosis first

On a copy of the database with invented data: set "Filed by" on a motion, change the type to Notice, and
open the panel. If "Filed by" still shows, close this task.

## Approach

When the type change moves the filing to another table, copy the tags that both types have, in the same
transaction. A value already in the new table wins. Keep the old row.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Run the diagnosis. | ☐ |
| 2 | Add the copy step to the edit route. Use the tag list of the new type to choose the keys. | ☐ |
| 3 | If the old row has tags that the new type lacks, name them in the answer, so the dialog can warn. | ☐ |
| 4 | When a change stays in the attachment table, check that the stored kind changes too. | ☐ |

## Risks

- **Attachments also have a hidden Motion row with the same id.** Do not take its tags for the user's.
- **Do not delete the old row.** Other rows may point to it.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| Invented motion with "Filed by" and "Filed on". Change to Notice. | Both show on the notice | Expected to fail; diagnosis confirms |
| Change it back to Motion | Both still show | Same |
| Motion with a tag that Notice lacks | The answer names that tag | Fails |

## Out of scope

- The seven types that become "other" (plan, question 7). When that mapping changes, use this copy step.
