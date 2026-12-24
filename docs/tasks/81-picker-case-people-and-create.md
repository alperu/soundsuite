# Persona picker: people of this case first, and "Create new"

**Status:** Done · **Effort:** S–M · **Priority:** P2 · **Created:** 2026-12-24
**Plan:** [`../PLAN-case-tags-and-persona-picker.md`](../PLAN-case-tags-and-persona-picker.md)
**Depends on:** [73](./73-add-form-filed-by-and-filed-on.md)

Counts, field names and code citations only. No case data.

## Problem

After task 73 the picker lists all personas by name. With many cases, the user must search each time for
the same few people. If the person does not exist yet, the user must leave the form, make the persona on
another page, and start again.

## What we have

| Fact | Where |
|---|---|
| The picker has no "create" choice when nothing matches | `src/components/case/ref-picker.tsx:1028-1035` |
| A create window exists. It cannot start with a name. | `src/components/personas/persona-create-modal.tsx:14-18`, `:77-85` |
| The create route does not look for doubles | `src/app/api/personas/route.ts:184-192` |
| A function that finds likely doubles exists | `src/lib/personas/dedup.ts:80-154` |

Local data: 20 people and 0 `PersonRole` rows. Roles alone cannot say who belongs to a case. One reader
found 4, 4, 0, 8 and 2 people in the five local cases, from case lists and filing tags.

## Approach

- **"In this case" first**, then "Everyone else", each by name. Take the first group from the case's
  people lists and from people tagged on its filings.
- **"Create 'Jane Sample'"** as the last row. It opens the create window with the name filled in.
- **Show likely doubles before creating,** with "Use this person".

## Work

| # | Item | Status |
|---|---|---|
| 1 | A read-only server query: people of one case, from the case lists and filing tags. | Done: `GET /api/cases/[id]/people`. It also reads the old columns, hearings and roles |
| 2 | An optional `caseId` prop on the picker, for grouping only. It must not hide anyone. | Done. The Add form, the tag panel and the tag review panel give it |
| 3 | The "Create" row, and a starting name for the create window. | Done. It shows when the user types a name, also with the arrow keys and Enter |
| 4 | Check for doubles before a create, in the picker and on the personas page. | Done in the create window, so both have it. `POST /api/personas` checks only when the caller sends `checkDoubles` |
| 5 | After a create, select the new person and return to the form with all fields kept. | Done |

## Risks

- **A case with no known people** shows only "Everyone else". That list must work alone.
- **Two windows on top of each other.** Escape and an outside click must close only the top one.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| 30 invented people, 3 linked to the case | Those 3 come first. The list shows all 30. | Fails |
| Type "Jane Q. Sample" when "Jane Sample" exists | The existing person shows before a new one can be made | Fails |
| Choose the existing person | No new person is made | Fails |
| Create a person from the Add form | The form keeps its fields, and the new person is selected | Fails |

## Not done

- The "Create new" button in the tag review panel does not use this window. It makes the person on apply,
  and its row already shows the likely doubles.
- Nobody looked at the two windows in the running app. Tests cover Escape, the outside click and the focus path.

## Out of scope

- Giving the person a role in the case. The rule for the side comes first (plan, question 6).
