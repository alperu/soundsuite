# The tag panel must save only what the user changed

**Status:** Done 2026-12-24 · **Effort:** S · **Priority:** P0 · **Created:** 2026-12-24
**Plan:** [`../PLAN-case-tags-and-persona-picker.md`](../PLAN-case-tags-and-persona-picker.md)
**Depends on:** nothing

Counts, field names and code citations only. No case data.

## Problem

The server works out which side filed a document from "Filed by". It adds the answer to each row it
sends. The tag panel then posts the whole row back. The server stores its own answer as if the user
had typed it. A stored answer always wins.

So a user who corrects "Filed by" later still sees the old side. Request A makes people use "Filed by"
more, so this fault would grow.

## What we have

| Step | Where |
|---|---|
| The read adds the side to each row | `src/app/api/haystack/[op]/route.ts:527-532`, `src/lib/haystack/refs.ts:538-543` |
| The panel posts the full draft, minus the `…Label` keys | `src/components/case/tag-panel.tsx:295-300` |
| The save drops `origin` but keeps the four markers, on purpose, for manual choices | `src/lib/haystack/commit.ts:131-135` |
| A stored marker wins over the worked-out one | `src/lib/haystack/refs.ts:477-480` |

Local data: 5 attachment rows have "Filed by", and 4 of them also hold a stored marker. The data cannot
show which markers a person set.

## Approach

Compare the draft with the record that the panel loaded. Send only the keys that differ. Send `null`
for a key the user cleared. The save already treats `null` as "remove this tag"
(`src/lib/haystack/commit.ts:411-413`).

A marker that the user turned on or off differs, so it is still sent. Manual choices keep working.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Add a small pure function, for example `changedKeys(record, draft)`. Compare values by content, so a list with the same items counts as equal. | ✅ `src/components/case/tag-changes.ts` |
| 2 | Use it in `handleSave` in `tag-panel.tsx`. Keep the `…Label` rule. | ✅ |
| 3 | If nothing changed, close edit mode and send nothing. | ✅ |
| 4 | Tests for the function and for one full save. | ✅ `tag-changes.test.ts`, `tag-panel-save.test.tsx`, `commit-origin.test.ts` |

## Risks

- **The full save also stored the document link by accident.** For attachments, the read fills in a
  missing `documentId` in its answer only (`src/app/api/haystack/[op]/route.ts:442-467`). After this
  change the panel no longer writes it. The search found three readers:
  `src/app/api/haystack/read-grid/route.ts:113` (a `document_id` filter), `src/app/api/personas/extract/route.ts:39-49`
  and `src/lib/personas/extract.ts:118`. They find nothing on a row with no stored link. Ingestion
  fills it for new files (`src/lib/tag-fill/fileref-sync.ts`).
- **Do not remove stored markers in bulk.** Some may be real choices.

## Acceptance

| Check | Expected | Now |
|---|---|---|
| Load an invented filing whose filer is marked `self`. Change an unrelated tag. Save. | The request holds that one key. No side marker is stored. | Passes; was a failure |
| Then change the filer to a person marked `judge`, save, and read again | The side is `courtIssued` | Passes; was a failure |
| Turn a side marker on by hand and save | The marker is stored | Passes; must stay so |
| Clear a tag and save | The request holds that key with `null`, and the tag is gone | Passes |

## Out of scope

- The rule that works out the side (plan, question 6).
- Old rows that already hold a stored marker.
