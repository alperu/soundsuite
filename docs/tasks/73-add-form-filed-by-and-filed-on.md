# "Filed by" and "Filed on" in the Add New Filing dialog

**Status:** Done 2026-12-24; the hand check of the motion and document pickers is open · **Effort:** M · **Priority:** P0 · **Created:** 2026-12-24
**Plan:** [`../PLAN-case-tags-and-persona-picker.md`](../PLAN-case-tags-and-persona-picker.md)
**Depends on:** [70](./70-tag-panel-saves-only-changes.md), [71](./71-filed-by-slot-and-ref-names.md), [72](./72-one-filed-date.md)

Counts, field names and code citations only. No case data.

## Problem

The Add dialog asks for the type and the title. The user must then open the filing and use the tag panel
to say who filed it and when. The user wants to set these at Add, and to pick the person from the
personas.

The dialog can also lose what the user typed. More fields would make that worse, so fix it here.

## What we have

| Fact | Where |
|---|---|
| The dialog sends type, title, volume and supplemental only | `src/app/case-management/[caseNumber]/page.tsx:927-938` |
| It creates the filing first, then parses the file | `src/app/case-management/[caseNumber]/page.tsx:948-952` |
| If parsing fails, a retry creates a second filing with `-2` in its address | `src/app/api/cases/[id]/filings/route.ts:96-105` |
| Detection overwrites the type and the title when it ends | `src/app/case-management/[caseNumber]/page.tsx:886-887` |
| The type field is locked during detection. The title field is not. | `src/app/case-management/[caseNumber]/page.tsx:2025-2034` |
| A persona picker exists and needs only props | `src/components/case/ref-picker.tsx:49-83` |
| A tag save by filing id and type exists, and the Edit dialog uses it | `src/app/case-management/layout.tsx:629-630` |

Three picker faults that this form would show:

- It cuts the list to 8 and does not say so (`src/components/case/ref-picker.tsx:532`). The local data
  has 20 people.
- Enter with no match saves `@` plus the typed text (`src/components/case/ref-picker.tsx:872-875`).
- A stored result skips the exclude list and the court filter (`src/components/case/ref-picker.tsx:730-735`).

## Approach

**Fields.** Every type: Filed by, Filed on. Order, Judgment and Decree also: Signed by, Signed on. All
are optional.

**Save in three steps:** create the filing, parse the file, save the tags with the haystack client that
the Edit dialog uses. Send only the fields the user filled in. Task 72 makes the tag save set
`filingDate` too, so the dialog does not send the date twice.

**Keep the filing id.** If step 2 or 3 fails, the dialog stays open and says which step failed. A retry
starts at that step.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Put the three steps in one function outside the page, so tests can run it with fake calls. | ✅ `addFiling` in `src/lib/filings/add-filing.ts`. The dialog is now `src/components/case/add-filing-dialog.tsx` |
| 2 | Keep the new filing id for a retry. If the user changed the type or title since, update that filing. | ✅ |
| 3 | Add the fields. Put the picker inside the white box of the dialog, which stops clicks from closing it (`[caseNumber]/page.tsx:1994`). | ✅ |
| 4 | Give the picker's `onChange` the name as well as the id. Show the name in the dialog. | ✅ |
| 5 | Picker, for people: sort by name, show all matches in the scroll list, and cut last. Apply the exclude list and court filter to stored results too. | ✅ The picker now reads up to 1000 people |
| 6 | Picker: accept typed text on Enter only if it starts with `@` and that record exists. | ✅ Without API access (401) the picker still takes typed text, as its own message says |
| 7 | Detection fills only fields the user has not touched. Ignore its answer if the dialog now shows another file. | ✅ The type stays locked during detection. A new file gets a new dialog |
| 8 | When the type changes and a field goes away, drop its value. Do not send it. | ✅ This also drops the volume and the supplemental mark |

## Risks

- **Do not pass `scopeCaseId` to the picker for a person.** People have no `caseRef`, so the list would
  be empty (`ref-picker.tsx:516-528`). The tag panel leaves it out too (`tag-panel.tsx:734-740`).
- **Do not show a side in this dialog.** With no roles stored, an opposing lawyer would get
  `thirdParty` (plan, question 6).
- **The picker serves other tags too.** Run its tests, and check motion and document pickers by hand.
- **The server may have more than 100 people.** The picker loaded 100. It now loads up to 1000.

## Acceptance

| Check | Expected | Now |
|---|---|---|
| Add an invented Response with both fields set | One filing, one document, `authoredBy` and `filedOn` saved, no side marker stored | Passes; was a failure |
| The same for an invented Motion | `authoredBy` is on the Motion row | Passes; was a failure |
| Make parsing fail once, then retry | One filing exists | Passes; was a failure |
| Make the tag save fail once, then retry | One filing exists, tags saved, no second parse | Passes; was a failure |
| Type a title while detection runs | The typed title stays | Passes; was a failure |
| Pick "Jane Sample" | The dialog shows "Jane Sample", not an id | Passes; was a failure |
| 30 invented people, no search text | The list shows all 30 | Passes; was a failure |
| Type an unknown name and press Enter | Nothing is saved | Passes; was a failure |
| Leave all new fields empty | Works as today, with no tag save | Passes |

## Out of scope

- More fields at Add (plan, question 2).
- Creating a persona from the dialog, and "people of this case first" (task 81).
- The filing queue and Auto-add. They have no form.
- The second "Add New Filing" dialog, in the case explorer
  (`src/components/document-context-menu.tsx:94-166`). It sends type, title and volume only. The
  function from work item 1 lets it get the same fields later. Ask the user if they want that.
- Moving the tag panel's field code into a shared part. Two fields do not need it.
