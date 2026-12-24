# Plan: tags at Add, a persona picker, and a tag check for the whole case

**Date:** 2026-12-24 · **Status:** proposed. No code for requests A and B yet.
**Tasks:** 70 to 82, listed under "Build order".

This file holds counts, field names and code citations only. All examples are invented.

The counts come from the local active profile database, across all its cases. The user's page runs on
a server that nobody read for this plan. Items marked *diagnosed, not verified* were not opened or
run by the writer of this plan.

## What the user asked

- **A.** When I add a filing, let me set more tags, such as "filed by", and pick the person from the
  personas.
- **B.** When I press the button, check `filedOn` and all the other tags in the case.
- **C.** Tidy the buttons at the top of the tag-fill panel. **Done in code in this run**
  (`src/components/case/tag-fill-review-panel.tsx`), so it has no task.

For B, the button is "Fill haystack tags" in the case toolbar
(`src/app/case-management/[caseNumber]/page.tsx:1923`). It opens the panel the user described. A
second button with almost the same name sits on each file row (`[caseNumber]/page.tsx:1777-1793`). That one cannot
save anything. See task 74.

## What exists today

| Part | Today | Where |
|---|---|---|
| Add New Filing | Sends type, title, volume and supplemental. Sends no tags and no date. | `src/app/case-management/[caseNumber]/page.tsx:927-938` |
| Filing route | Accepts `filingDate`, but the dialog never sends it. | `src/app/api/cases/[id]/filings/route.ts:77` |
| Persona picker | Exists, and the tag panel uses it for every person tag. The Add dialog does not. | `src/components/case/tag-panel.tsx:614-632` |
| Tag save | One function saves tags for every filing type. It makes the tag row if it is missing. | `src/lib/haystack/commit.ts:382-397` |
| Tag-fill | Goes through every filing. Asks for 8 fields. `filedOn` is one; "filed by" is not. | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:42-52`, `:191` |
| Tag-fill result | Returns proposals only. Does not say what it checked, skipped or failed to read. | `src/app/case-management/[caseNumber]/page.tsx:1300`, `:2248` |

Local counts: 94 filings, 22 of them of type Motion. 20 people. 0 `PersonRole` rows. 34 filings have
`filingDate`. "Filed by" is set on 5 of 43 attachment rows and on 0 of 64 Motion rows.

## The one name for "filed by"

**Store it as `authoredBy`. Show it as "Filed by". It holds one person.**

- **Meaning:** the person who signed or submitted the filing.
- **Type:** one `Ref` to a `Person`, kept in the `tags` JSON. No database change.
- **On every filing type.** Motion does not have it yet. Task 71 adds it.

Three other things look like "filed by". Do not use them for it:

| Name | What it means | Why not |
|---|---|---|
| `movantRef` | The party that asks for relief (`src/components/case/tag-spec.ts:363-375`) | That party and the person who filed can differ. The code that works out the side reads only `authoredBy` (`src/lib/haystack/refs.ts:483`). |
| `ssEtl.filedBy` | A side, written by auto-ingest as evidence (`src/lib/haystack/ops/auto-ingest.ts:699`) | It is a word such as "respondent", not a person. |
| `selfFiled`, `opposingFiled`, `courtIssued`, `thirdParty` | The side, worked out on each read (`src/lib/haystack/refs.ts:457-531`) | It follows from the person. It is not a second place to type it. |

Do not add a new `filedBy` or `filedByRef` tag. That would store one fact twice.

**Tag or column?** `MotionAttachment` also has an `authoredById` column. It is empty on all 43 local
rows, and three of the five filing tables have no such column. The tag is the one source. Where both
exist, the tag wins (task 71).

## The Add form

New fields in "Add New Filing". All are optional.

| Filing type | Fields to add |
|---|---|
| Every type | Filed by (`authoredBy`), Filed on (`filedOn`) |
| Order, Judgment, Decree | Also: Signed by (`signedBy`), Signed on (`signedOn`) |
| Clerk's Record, Reporter's Record | Keep volume and supplemental as they are |

All other tags stay in the tag panel on the filing page. A long form at Add would slow every add. If
the user wants more fields here, question 2 below decides which ones.

**Save order:** create the filing, then parse the file, then save the tags. An attachment row takes its
document link from the documents that exist when the row is made
(`src/lib/haystack/ensure-filing.ts:139-143`), so the tags go last. If a step fails, the dialog stays
open, keeps the filing id, and a retry goes on from the failed step.

**No form, no tags:** the filing queue, Auto-add and "Parse selected" show no form. Their filings have
no "Filed by" until someone sets it or tag-fill proposes it (task 78). The queue and Auto-add part is
*diagnosed, not verified*.

## The persona picker

Use the `RefPicker` that exists. Do not write a second one. It needs only props
(`src/components/case/ref-picker.tsx:49-83`), and it opens above the dialog (`:895` against `z-50`).

**Needed for the first version (task 73):**

- Sort by name and show all matches. Today it shows 8 and does not say that there are more
  (`ref-picker.tsx:532`).
- Refuse typed text that matches nobody. Today, Enter saves it as a link to nobody (`:872-875`).
- Return the name with the id. Today it returns only the id, so the dialog would show an id.
- Preselect no role. A lawyer, a party, a judge or a clerk can file.
- Do not pass `scopeCaseId`. People have no `caseRef`, so the list would be empty (`:516-528`).

**Later (task 81):** people of this case first, and "Create new persona" with a check for duplicates.

## The tag check for the whole case

The button gets two steps:

1. **Check, without a model.** One request for the whole case. It returns one status for each filing
   and tag. It writes nothing, not even a log row.
2. **Look for values, with the model.** Only when the user asks. It works on the open tags only, one
   filing at a time as today.

The tag list comes from `TAG_SPEC_BY_KIND` (`src/components/case/tag-spec.ts:446`), so it follows the
filing type. The case record's own tags are listed too. Unset yes/no markers are left out, or the list
would be too long.

| Status | Meaning |
|---|---|
| `confirmed` | A rule read the document and found the stored value |
| `set` | A value is stored. Nothing was compared with it |
| `conflict` | A value is stored, and the document says something else |
| `proposed` | Empty, and a value was found |
| `missing` | Empty. We looked and found nothing |
| `not-checked` | Empty. No rule or model question covers this tag |
| `no-text` | The filing has no document, or the document has no indexed text |
| `error` | The index, the model or the request failed |

This extends the dry-run answer of the route we have. It does not add a second route.

**Saving rules:** a person's choice wins. A save sends the value the user saw, and the server refuses it
if the stored value has changed since (task 75). The select-all checkbox never selects a conflict.

## Build order

| Step | Task | Why here |
|---|---|---|
| 1 | [70 tag panel saves only changes](./tasks/70-tag-panel-saves-only-changes.md) | Stops each save from storing the side as a manual choice |
| 2 | [71 one filed-by slot](./tasks/71-filed-by-slot-and-ref-names.md) | Motion needs the tag before a form can offer it |
| 3 | [72 one filed date](./tasks/72-one-filed-date.md) | Must come before Add fills dates |
| 4 | [73 tags in the Add form](./tasks/73-add-form-filed-by-and-filed-on.md) | **Request A** |
| 5 | [74 per-file fill button](./tasks/74-per-file-fill-button.md) | Small, and does not depend on other tasks |
| 6 | [75 refuse a stale apply](./tasks/75-refuse-a-stale-apply.md) | Protects values before more get proposed |
| 7 | [76 a status for each tag](./tasks/76-tag-status-for-the-case.md) | **Request B** |
| 8 | [77 read the stamp on the right pages](./tasks/77-file-stamp-from-page-text.md) | Finds more `filedOn` values |
| 9 | [78 tag-fill proposes filed-by](./tasks/78-tag-fill-proposes-filed-by.md) | Covers filings added without a form |
| 10 | [79 persona merge and delete](./tasks/79-persona-merge-and-delete-keep-tags.md) | Matters more once people use "Filed by" |
| 11 | [80 search by filed-by and filed-on](./tasks/80-search-filed-by-and-filed-on.md) | The new values must be findable |
| 12 | [81 picker: this case first, create new](./tasks/81-picker-case-people-and-create.md) | Comfort, after the basics |
| 13 | [82 keep tags when the type changes](./tasks/82-keep-tags-when-type-changes.md) | Stops a type edit from hiding tags |

## Open questions for the user

1. ~~Is "Filed by" the person or the side?~~ **Decided 2026-12-24: the person.** "Filed by" is a persona,
   stored as `authoredBy`. The side is worked out from that persona.
2. **Which other tags do you want in the Add form?** We assume none beyond the table above.
3. **Did you mean the toolbar button for request B?** We assume yes. If you meant the small button on a
   file row, do task 74 first.
4. **Should the check include the case record's own tags,** such as the court and the parties? We assume
   yes, as set or missing only.
5. **What does "received on" mean?** The tag help says the day the file reached Sound Suite
   (`src/components/case/tag-spec.ts:255`). The model is asked for a "received" date in the document
   (`src/lib/tag-fill/extractor.ts:263`). We suggest the first meaning, and no model question for it.
6. **What should the side show when we do not know it?** Today a filer with no known role becomes
   `thirdParty` (`src/lib/haystack/refs.ts:529-530`). With 0 `PersonRole` rows, an opposing lawyer
   gets that label. We suggest no label, and reading the sides from the case's own people lists. This
   changes what old rows show, so it has no task until you agree.
7. **What are these types: Memorandum, Stipulation, Writ, Summons, Complaint?** They are saved as
   "other" today. Do you also want a "Proposed Order" type in the list?
8. **May we remove text that looks like case data from the code and docs?** A checker saw some in the
   tag-fill route, `tag-spec.ts` and `docs/extractable-fields-audit.md`.

## Found on the way, no task yet

- **Add as Exhibit can leave an empty filing.** It calls parse without a filing id
  (`src/app/case-management/[caseNumber]/page.tsx:990-994`), so parse finds or makes one from the file
  name (`src/app/api/cases/[id]/parse/route.ts:105-109`). A fix must check the filing type first: the
  exhibit route refuses the two record types (`src/app/api/documents/[id]/exhibit/route.ts:80-87`).
  Read in code, not run.
- **Seven filing types become "other".** Counter Motion and Supplemental Notice are the clear mistakes
  (`src/lib/filings/classify-entity-kind.ts:68-75`, `:98-120`). No local filing uses any of the seven.
  Count them on the server first, because a new mapping moves where their tags live.
- **Adding several selected files as a new filing opens the dialog for one file only**
  (`src/app/case-management/[caseNumber]/page.tsx:1614`). It does not say so.

## Not proven yet

- Nobody opened the server data. Run the same counts there, read-only, before any change to old rows.
- Auto mode refused some reads during the research: the filing queue and detection routes, and the
  stored page text. Claims about them are marked in the tasks. The review later read the panel and the
  free-text search code, and those claims now have citations.
- Code comments such as "task #70" belong to an older list. They do not mean the tasks here.
- Nobody ran the tag-fill route. It calls a paid or local model.
- No new test was written or run. In the task files, "Today: Fails" comes from reading the code.
