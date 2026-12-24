# One "Filed by" slot on every filing type

**Status:** Done 2026-12-24 · **Effort:** S · **Priority:** P0 · **Created:** 2026-12-24
**Plan:** [`../PLAN-case-tags-and-persona-picker.md`](../PLAN-case-tags-and-persona-picker.md)
**Depends on:** nothing

Counts, field names and code citations only. No case data.

## Problem

The tag for the person who filed is `authoredBy`. Motion does not have it. Motion is the largest filing
type in the local data, with 22 of 94 filings. So nobody can set "Filed by" on a motion.

Eight other person tags show a raw id in place of a name, because one list leaves them out. `signedBy`
is one of them, and the Add form needs it.

## What we have

| Fact | Where |
|---|---|
| Attachments have `authoredBy` | `src/xeto/cc.courtlens.legal/specs.xeto:312`, `src/components/case/tag-spec.ts:356` |
| Both record types have it | `src/components/case/tag-spec.ts:1262`, `:1322` |
| Motion does not | `src/xeto/cc.courtlens.legal/specs.xeto:150-174`, `src/lib/legal/types.ts:149-160` |
| A comment in the motion block says the side comes from `authoredBy` | `src/components/case/tag-spec.ts:709` |
| The scope graph reads it on attachments but not on motions | `src/lib/scope/connectivity.ts:152`, `:125-137` |
| The code that works out the side already covers Motion rows | `src/lib/haystack/refs.ts:415-417` |
| That code prefers the column; the scope graph prefers the tag | `src/lib/haystack/refs.ts:483`, `src/lib/scope/connectivity.ts:152` |
| The list of known person tags | `src/lib/haystack/ref-keys.ts:21-85` |
| The panel guesses a role from the tag name, for judge, clerk, reporter and lawyer names only | `src/components/case/tag-panel.tsx:666-675` |

**Missing from the list of known tags:** `signedBy`, `affiant`, `notarizedBy`, `servedBy`, `preparedBy`,
`reporter`, `parties`, `designatedRef`. Two filing links are missing too: `objectionTo` and
`supplements`. The list has a comment about the same fault for `from` and `to` (`ref-keys.ts:75-78`).

## Approach

Keep the stored name `authoredBy`. Add it to Motion as a tag only, so the database does not change. Add
an optional `label` to `TagSpec`, and show "Filed by" wherever the panel shows this tag.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Add `authoredBy: Ref?` to Motion in `specs.xeto`, in `types.ts`, and in the motion block of `tag-spec.ts`. Check if the Xeto library needs a build step. | ✅ No build step: the namespace reads `src/xeto` at start, and `scripts/xeto-smoke.mjs` passes 6 of 6 |
| 2 | Read it in `refsFromMotion`. Count it as a person in `missingForMotion` (`connectivity.ts:197-203`). | ✅ |
| 3 | Add `label?: string` to `TagSpec` and set "Filed by" on each filing-type `authoredBy` row. Show it in the panel. | ✅ Five rows; the event type keeps its own name |
| 4 | Add the ten missing names to `REF_TARGET_TABLE`. | ✅ |
| 5 | In `inferPersonMarker`: `signedBy` gives judge, `clerkRef` gives court clerk, `reporterRef` and `reporter` give court reporter. | ✅ |
| 6 | In `deriveOrigin`, read the tag first and the column second. | ✅ |
| 7 | Correct the help text that says ingestion fills `authoredBy` (`tag-spec.ts:1080`). No code does that. | ✅ |

## Risks

- **A motion with only "Filed by" set stops counting as unconnected** (`connectivity.ts:162-165`).
  Attachments already work this way.
- **`reporter` and `parties` are common words.** Check that no other record type stores plain text under
  them before you add them. Checked on the local data: no row of any type holds either name.
- **Two names for one role:** the transcript type says `reporter`; the Reporter's Record says
  `reporterRef` (`tag-spec.ts:1430`, `:1291`). Do not rename either here. Add both to the list.

## Acceptance

| Check | Expected | Now |
|---|---|---|
| New test: every row in `tag-spec.ts` with a `refTarget` is in `REF_TARGET_TABLE` | Passes | Passes; was a failure |
| New test: `refsFromMotion` on an invented row with `authoredBy` | Returns it | Passes; was a failure |
| Set "Filed by" on an invented motion to a person marked `self`, then read it | The name shows, and the side is `selfFiled` | Passes; the panel had no such row |
| Invented row with column = person A and tag = person B | The panel, the scope graph and the side all use B | Passes; the side was wrong |
| An invented order with `signedBy` set, after a reload | Shows the person's name | Passes; was a failure |

## Out of scope

- Any new `filedBy` tag.
- Copying person tags into columns. That would store one fact twice.
- The Add form (task 73) and search (task 80).
