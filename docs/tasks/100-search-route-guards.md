# Put the access check on every search route

**Status:** Partly done 2026-12-24, not deployed. Item 4 (live test) is open · **Effort:** XS–S · **Priority:** P1 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md)
**Depends on:** nothing. Extends [`09-api-surface-guard-v6.md`](./09-api-surface-guard-v6.md)

Field names and code citations only. No case data.

## Problem

Search routes return text from case documents. Under `src/app/api/search` there are 16 route files. Only the deep
search route calls `requireApiAccess`. No middleware or proxy file adds the check for the others.

This came up during the check of `whereClauses`. The field report did not raise it.

## What we have

The routes this check looked at. Item 1 lists the rest.

| Route | Access check | Where |
|---|---|---|
| `/api/search/deep` | Yes | `src/app/api/search/deep/route.ts:31` |
| `/api/search/unified` | None found | takes `whereClauses` at `route.ts:77-78` |
| `/api/search/ai` | None found | takes `whereClauses` at `route.ts:108`, `:174` |
| `/api/search/pattern` | None found | returns case text |
| `/api/search/chunk-preview` | None found | returns case text |

A test for this already exists for the deep route: `src/app/api/__tests__/route-guard-matrix.test.ts`.

## Approach

Use the same check as the deep route. Let the test find a route that forgets it.

## Work

| # | Item | Status |
|---|---|---|
| 1 | List every route under `src/app/api/search`, and whether it has the check. | ☑ 16 files, 18 handlers. Only `deep` had it. See "Result" |
| 2 | Add `requireApiAccess` to each one that returns case data. | ☑ On all 18, as the first statement |
| 3 | Add each route to the guard test. Make the test fail when a new search route has no check. | ☑ `search-route-guards.test.ts` finds the route files itself |
| 4 | Test the dashboard on localhost and through its normal address. | ☐ Open. Needs a deployed server. Tests cover both cases with invented requests |

## Risks

- The dashboard calls these routes from the browser. A wrong rule would lock out the user.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| A request with a non-local `Host` and no key, to each search route | 401 | Fails, except deep search (read in code) |
| The dashboard's own search | Works | Passes; must stay so |

## Out of scope

- Keys that open only some cases.
- Routes outside `src/app/api/search`.

## Result 2026-12-24

| Route under `/api/search` | Methods |
|---|---|
| `ai`, `axon-generate`, `chunk-preview`, `deep`, `interpret`, `unified` | POST |
| `path-values`, `pattern`, `refs/[id]`, `semantic` | GET |
| `chat-attachments` | GET, POST |
| `chat-attachments/[id]` | DELETE |
| `chat-attachments/[id]/file` | GET |
| `chat-attachments/[id]/reindex` | POST |
| `presets` | GET, POST |
| `presets/[id]` | DELETE |

- **Test:** `src/app/api/__tests__/search-route-guards.test.ts`, 91 tests. 34 failed before the fix. For each handler: a
  remote address or host gets 401 and reads nothing; localhost, a signed-in session and a valid key pass.
- **Callers:** only the dashboard's own browser code, and three scripts that use localhost by default. The session
  cookie has `path: '/'`, so the browser sends it to these routes.
- **The same-origin Haystack proxy** (`/api/haystack-proxy`) does not call a search route. It did not change.
- `ai` calls a paid model, so it has `profile: 'routed'`, as `deep` has. This matters only with
  `MCP_AUTH_STRICT_LOOPBACK=routed`.
- The semantic and pattern tabs now show the reason of a refusal. Before, they showed "Search failed".

**What changes for the user:** at an address that is not local, the search page now needs a sign-in at
`/admin/login`. The case list and deep search already needed it. Without a sign-in, the search page shows an error; it does
not go to the sign-in page by itself.
