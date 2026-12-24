# Changing a filing's type must keep its tags

**Status:** Done, but for the two admin routes below · **Effort:** S–M · **Priority:** P2 · **Created:** 2026-12-24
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
| 1 | Run the diagnosis. | Done, on a copy of the local database with an invented motion. "Filed by" and "Filed on" were both gone |
| 2 | Add the copy step to the edit route. Use the tag list of the new type to choose the keys. | Done: `src/lib/filings/keep-tags.ts`, in the transaction of the edit route |
| 3 | If the old row has tags that the new type lacks, name them in the answer, so the dialog can warn. | Done: `tagsNotCopied`. Both edit dialogs show it. It also names a tag when the new table already had another value |
| 4 | When a change stays in the attachment table, check that the stored kind changes too. | It did not. It does now, with the kind marker |
| 5 | Keep a filed date that only the new row has. | Done. Found in review: with no date on the filing and the old row, the copy deleted it |
| 6 | Write the hearing date of a transcript to the column of a Reporter's Record. | Done. Found in review: as a tag it hid each later edit of the column |

## Risks

- **Attachments also have a hidden Motion row with the same id.** Do not take its tags for the user's.
- **Do not delete the old row.** Other rows may point to it.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| Invented motion with "Filed by" and "Filed on". Change to Notice. | Both show on the notice | Expected to fail; diagnosis confirms |
| Change it back to Motion | Both still show | Same |
| Motion with a tag that Notice lacks | The answer names that tag | Fails |

## Facts

- The filed date follows `Filing.filingDate`, so an old row cannot replace a date. If the filing and the row
  that was left have no date, a date on the new row stays, and the filing takes it.
- The copy never writes the volume or the supplement. The filing row holds them, and citations read them
  there.
- The two edit dialogs sent the filing and the tags at the same time. They now send the tags second, so
  that save cannot undo the copy.
- On a copy of the local data, each of the 94 filings went to another table and back: no error, 108 of 127
  tags kept, the other 19 named, and no type, volume, supplement, date or title changed. 14 rows without a
  file link got the link to the filing's own document.
- Tests: `src/app/api/cases/[id]/filings/__tests__/change-type.test.ts`. It has the test that task 101 asks
  for: a Clerk's Record and a Reporter's Record keep type, volume and supplement after other edits.

## Not done

- Two admin routes also change a type and do not copy tags: `src/app/api/admin/filings/reclassify/route.ts:146`
  and `src/app/api/admin/filing-types/route.ts:145`.
- If the user clears a tag under the new type and changes back, the old row shows the tag again.
  The filed date does this too, unless the same edit clears it. The code cannot tell a cleared date from a
  date that an older version left behind. The user decides if that is right.

## Out of scope

- The seven types that become "other" (plan, question 7). When that mapping changes, use this copy step.
