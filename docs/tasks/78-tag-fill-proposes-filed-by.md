# Tag-fill proposes "Filed by", and the user picks the persona

**Status:** Done · **Effort:** M · **Priority:** P1 · **Created:** 2026-12-24
**Plan:** [`../PLAN-case-tags-and-persona-picker.md`](../PLAN-case-tags-and-persona-picker.md)
**Depends on:** [71](./71-filed-by-slot-and-ref-names.md), [73](./73-add-form-filed-by-and-filed-on.md) (picker fixes), [75](./75-refuse-a-stale-apply.md), [76](./76-tag-status-for-the-case.md)
**Related:** [`53-haystack-etl-ops-and-auto-ingest.md`](./53-haystack-etl-ops-and-auto-ingest.md), "Person resolution"

Counts, field names and code citations only. No case data.

## Problem

No code sets "Filed by" today. The Add form (task 73) covers new filings added by hand. It does not cover
old filings, or those that the queue and Auto-add create.

People matching is also too loose. Tag-fill links a proposed name to a persona if one name contains the
other. A short name can link to the wrong person.

## What we have

| Fact | Where |
|---|---|
| The field list has no `authoredBy`. It exists twice. | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:31-52`, `src/lib/tag-fill/extractor.ts:24-33` |
| The model question lists its fields by hand | `src/lib/tag-fill/extractor.ts:260-270` |
| A person proposal carries a name and a possible match | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:125-129` |
| Two copies of the loose match, both with a limit of 40 points | `src/app/api/cases/[id]/fill-haystack-tags/route.ts:566-599`, `src/lib/tag-fill/extractor.ts:463-494` |
| A better match by bar number, email and name exists | `src/lib/personas/dedup.ts:80-154` |
| A persona extractor exists. It reads the first 3 and last 5 pieces, for the caption and the signature block. **It gave nothing:** `VectorStore.search` returns no rows for a filter with no query. On a copy of the local table it returned text for 0 of 92 documents. | `src/lib/personas/extract.ts:183-187`, `:296` |
| It proposes people, and a second route saves the ones the user confirms. It does not set "Filed by". | `src/app/api/personas/extract/route.ts:17-35`, `src/app/api/personas/extract/bulk-confirm/route.ts:55-146` |
| Auto-ingest saves a name as text, as evidence | `src/lib/haystack/ops/auto-ingest.ts:698-702` |

Local data: no filing row of any type holds that auto-ingest text. The server is not checked. One reader found signature
words such as "Attorney for" in 53 of 66 filings. That is an upper limit, not a count of names.

The review panel lets a user accept or delete a person proposal, but not change the person
(`src/components/case/tag-fill-review-panel.tsx:708-737`).

## Approach

Ask for one person: the one who signed or submitted the filing. Show the line of text that proves it. The
user chooses "use this persona", "pick another" or "create new". Save only after that click.

For filings that auto-ingest handled, use the stored name as a proposal, with no model call.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Keep one field list and import it in both files. Add `authoredBy`. | Done. `src/lib/tag-fill/fields.ts` |
| 2 | Add the question to the model prompt, with an evidence quote. | Done. Key `author` |
| 3 | Give the model the signature block. Today's text may leave it out. Reuse `fetchSignatureAndCaptionChunks` from the persona extractor. Do not write a second one. | Done. Repaired it first: it now reads the rows directly and with no limit. 92 of 92 local documents give text, and 46 hold signature words |
| 4 | Use `findDedupMatches` for proposals. Return up to 3 matches. | Done. `matchPerson` in `extractor.ts` replaces both loose matches |
| 5 | Panel: open the picker on any person proposal. Send the chosen person's id. | Done. Buttons: "Use ...", "Pick another", "Create new" |
| 6 | For `authoredBy`, never link or create a person without a choice by the user. | Done, on the server too: it answers `needs-choice` |
| 7 | Offer the stored auto-ingest name as a proposal. Never turn the side word into a person. | Done. A name such as "Attorney for Respondent" is refused |

## What changed for the other person tags

The judge, movant, respondent, reporter and clerk tags link by themselves only when one persona has the
same name. Case, dots and "Hon." do not count. A name that is only alike needs a choice. When nobody is
alike, an accept still makes a new persona.

## Tests

`fill-haystack-tags/__tests__/authored-by.test.ts`, `src/components/case/__tests__/tag-fill-person-choice.test.tsx`,
`src/lib/personas/__tests__/signature-chunks.test.ts`. The model answers are invented. No test asks a real
model, so how often the model finds the right signer is not measured.

## Risks

- **A signature block can name several lawyers.** Propose one and show the text.
- **A signer is not always the person who filed.** The user decides.
- **Do not move old text into tags in bulk.** That would create wrong and double personas.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| Fake model answer that names "Jane Example", who exists | One `authoredBy` proposal, with the match and the text | Fails |
| Accept it | `authoredBy` points to that person. No new person. | Fails |
| Pick another persona, then accept | The picked person is saved | Fails |
| Name "Jane Sample" when only "Jane Q. Sample" exists | The match is shown, and nothing links until a click | Fails |
| Invented filing with a stored auto-ingest name | A proposal appears with no model call | Fails |

## Out of scope

- The side of the filer (plan, question 6).
- Filling "Filed by" for the case record.
