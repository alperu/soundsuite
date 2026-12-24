# Persona merge and delete must follow the tags

**Status:** Done · **Effort:** M · **Priority:** P1 · **Created:** 2026-12-24
**Plan:** [`../PLAN-case-tags-and-persona-picker.md`](../PLAN-case-tags-and-persona-picker.md)
**Depends on:** [71](./71-filed-by-slot-and-ref-names.md) (the full list of person tags)

Counts, field names and code citations only. No case data.

## Problem

When the user merges two personas, the tags that pointed to the removed one stay as they are. The filing
then shows "(missing)". Delete has the same fault. Its safety check looks only at roles.

Task 73 puts more people into tags, so each merge would break more filings.

## What we have

| Fact | Where |
|---|---|
| Merge moves roles and three Motion columns, then deletes the person | `src/app/api/personas/merge/route.ts:47-63`, `:77` |
| Delete counts roles only | `src/app/api/personas/[id]/route.ts:161-173` |
| A link to a missing person shows "(missing)" | `src/lib/haystack/refs.ts:403-406`, `:645` |
| Tags hold a person in two shapes, `"@id"` and an object | `src/lib/haystack/refs.ts:275-290` |
| Three routes save a third shape, `@person-<id>`, that matches no id | `src/app/api/personas/[id]/roles/route.ts:99`, `src/app/api/personas/extract/bulk-confirm/route.ts:123`, `src/app/api/personas/admin/manual-define/route.ts:183` |

The database has 13 columns that point to a person. Merge updates four. A checker confirmed that the
database clears the other links or, for roles, deletes the row.

Local data: 0 `PersonRole` rows, so the delete check blocks nothing. One reader counted 11 of 20 people
in use by filing or case tags.

## Approach

Write one server function that finds every link to a person: all 13 columns, and the tags of Case,
Motion, MotionAttachment, MotionEvent, Hearing, ClerksRecord, ReportersRecord and PersonRole. It must
read both shapes and lists.

- **Merge** uses it to point every link to the kept person, in one transaction.
- **Delete** uses it to refuse, with a count, while any link exists.

## Work

| # | Item | Status |
|---|---|---|
| 1 | The find function. Take the tag names from the list that task 71 completes. | Done. `src/lib/personas/links.ts`. It also finds a link under an unknown tag name, and the old `movantRefV` copy, which holds the link as JSON text |
| 2 | Merge: repoint columns and tags. Remove doubles in lists. | Done |
| 3 | Merge: clear the stored display names, so the new name shows at once. | Done. It clears the name cache, `dis` in the link, and a saved `<tag>Label` |
| 4 | Merge screen: show how many filings will change before the user confirms. | Done. `GET /api/personas/[id]/links`. "Confirm merge" stays off until the count is there |
| 5 | Delete: return 409 with the count and "merge instead". | Done. Error `persona_in_use`; it replaces `persona_has_roles` |
| 6 | All three routes: save `@<id>` like all other code. Check for old rows first. | Done. 0 local rows. The server is not checked, so merge also reads `@person-<id>`. `scopeRef` had the same fault on the next line (`@case-<id>`, `@motion-<id>`) and is fixed too |

## Tests

`src/app/api/personas/__tests__/merge-and-delete.test.ts` and
`src/components/personas/__tests__/persona-merge-modal.test.tsx`, with a fake database.

A run on a copy of the local database: delete of a used person gave 409 and changed nothing. A merge that
failed at its last step changed nothing. A good merge changed 17 records, as counted, and no table held the
old id. No Clerk's Record or Reporter's Record column changed but the reporter link.

## Risks

- **A merge cannot be undone.** Tell the user to back up the database first.
- **A name that is missing from the list is a link that is missed.** Add a test that ties the list to
  `tag-spec.ts`.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| Invented persons A and B. B is in `authoredBy` twice, once in each shape, in `signedBy`, and in a list that also has A. Merge B into A. | No tag or column holds B. The list holds A once. The name shown is A's. | Fails |
| Delete a person who is used in one tag only | 409 with a count of 1 | Fails: deleted |
| Delete a person who is used nowhere | Deleted | Passes today |
| Make one update fail in the middle of a merge | Nothing changes | New check |

## Out of scope

- Finding double personas. That exists.
- Repair of old broken links. Count them first, read-only.
