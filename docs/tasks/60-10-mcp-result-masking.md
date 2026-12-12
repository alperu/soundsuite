# Task 60-10 — Mask MCP tool results (and unmask tool arguments)

**Parent:** [60-pii-masking.md](60-pii-masking.md) · **Decision:** D4, decided by the operator
on 2026-12-12: mask MCP results in v1.
**Needs:** 60-02 (core), 60-03 (recognizers). Can run beside 60-04.

## Why

Every MCP tool result goes into the user's MCP client (for example Claude Desktop), and that
client sends it to its cloud model. For a user who works mostly through Claude Desktop, this
is the largest outbound path. Masking only Sound Suite's own AI calls would leave it open.

What this does **not** cover: text the user types into the client. If the user types a real
name, it has left already. Say this in `public/docs/install-mcp.md`.

## Where to hook (code check, 2026-12-12)

Do **not** put masking inside `ToolRegistry.execute`. Dashboard routes call it directly and
need real text: `api/draft/chat`, `api/search/{ai,semantic,pattern,unified}`,
`lib/search/deep-search.ts`. Their cloud calls are masked by 60-04 instead.

Hook at the two MCP entry points only:

| Entry | File | Used by |
|---|---|---|
| REST execute | `src/app/api/mcp/execute/route.ts:146` | stdio bridge (`scripts/mcp-bridge/bridge.mjs`), `mcp-proxy` :9191 |
| MCP server :3001 | `src/lib/mcp/mcp-server.ts:205` | direct MCP clients |

Both call one new function, so the rule lives in one place:

```ts
// src/lib/privacy/mcp-boundary.ts
export async function executeMasked(
  registry, tool: string, params: object, ctx, profile,
): Promise<ToolExecutionResult>
//  1. unmaskArgs(params)     placeholders → real values
//  2. registry.execute(...)  real text inside the server
//  3. maskResult(result)     real values → placeholders
```

A test lists every caller of `registry.execute` in `src/app/api/mcp/**` and `src/lib/mcp/mcp-server.ts`
and fails if one does not go through `executeMasked`.

## Placeholder form

- Readable and stable for the whole profile: `[PERSON k9x2]`, `[ORG m3p0]`, `[SSN q7d1]`,
  `[TCKN a2b9]`, `[PHONE …]`, `[ADDRESS …]`, `[EMAIL …]`, `[CAUSE …]`, `[DOB …]`.
- **Profile-wide** IDs, not case-scoped: one MCP session spans many calls and cases, and the
  model must see the same person under the same placeholder every time. Use the same
  `HMAC(profileKey, type + normalised value)` rule as D1 (60-06), with a different prefix
  (`"mcp:"`), so an MCP placeholder cannot be matched to an embedding stand-in.
- Name forms map to one canonical person first (60-03), so `ROE`, `Jane Roe` and
  `Roe, Jane` share one placeholder.
- Tag drift: the model may write `[Person k9x2]` or `[PERSON:k9x2]`. The argument matcher is
  lenient on case, space and `:` (same rules as 60-05).

## The map must be stored for MCP

An HMAC ID cannot be reversed. For names from the case DB the server can recompute the
table, but for values found by regex in text (an SSN in a PDF) the only way back is a stored
entry. So MCP needs option **B** of D6, whatever chat uses:

- new Prisma model `PrivacyToken { id, type, valueEnc, createdAt, lastSeenAt }`, per
  profile DB; `valueEnc` is AES-GCM with the profile key (`privacy.hmacKey` file, not the DB);
- written when `maskResult` emits a placeholder; read by `unmaskArgs` and the Reveal page;
- purge entries not seen for N days (setting, default 90).

Use `db push` with a backup first (CLAUDE.md). No `migrate dev`.

## What is masked in a result

- Every string in `result.data`, walked recursively, including file names, folder paths,
  case names, evidence text, research reports and `ss*` op results.
- Not masked: keys, numbers, booleans, and protected spans (document IDs, chunk IDs, citation
  markers, profile name), so the model can still call `get_chunk_context` and
  `retrieve_exhibit` with real IDs.
- Error messages too (`result.error`); they can quote a file name.
- Binary or base64 fields (exhibit images): refused under masking, with a clear error,
  because images cannot be scrubbed (same rule as D3).

## Tool arguments

- Before execute, every string argument is scanned for placeholders and each is replaced by
  its real value.
- An unknown or expired placeholder in a **read** tool: leave the text as is and add a
  `warnings: ["unknown placeholder [PERSON zz99]"]` field.
- An unknown placeholder in a **write** tool (`ssCaseEnsure`, `preset_save`,
  `ssPromoteDiscovered`, any tool marked `writes: true`): refuse with
  `PRIVACY_UNKNOWN_PLACEHOLDER`. Never write placeholder text into case data.
- The MCP server instructions and the `query_case_knowledge` / `scan_for_pattern`
  descriptions gain one line: "Names and numbers appear as placeholders such as
  `[PERSON k9x2]`. Use them exactly as shown in arguments; the server resolves them."

## Showing the human the real text

The client has no map, so Claude's answer holds placeholders.

1. **Reveal page** (v1): `/privacy/reveal` in the dashboard. Paste text, get it restored
   from `PrivacyToken`. Runs on the server, behind normal auth; nothing goes to a model.
   Copy button, and a "download as .md" button.
2. **Link in results** (v1, small): each masked result carries
   `privacy: { masked: true, revealUrl: "<dashboard>/privacy/reveal" }`, so the user knows
   where to go.
3. **MCP App panel** (later, spike first): a panel in Claude Desktop that restores text
   without putting it in the model's context. Not verified that the client keeps panel
   content out of the model. Do not build until checked.

## Switch

- Setting `privacy.mcpMask: 'off' | 'on'`, per profile, on `/admin/privacy` (60-07).
  Default `on` when `privacy.mode = enforce`.
- **No MCP tool may turn masking off.** A document could hold an instruction that makes the
  model call such a tool. The switch is admin-only (dashboard or REST with an admin key).
- Every result carries `privacy.masked: true|false`, so the user can see the state.

## Audit

Per call, log to the 60-07 audit: tool, count per type masked, count of args unmasked,
unknown placeholders. Never the values.

## Tests (synthetic data only)

- Sentinel fixture (60-08): run every MCP tool through `executeMasked`; no sentinel string
  in the JSON result.
- Same person in two calls and two cases → same placeholder.
- `query_case_knowledge({ query: "[PERSON k9x2] testimony" })` → the registry sees the real
  name.
- Unknown placeholder in a write tool → `PRIVACY_UNKNOWN_PLACEHOLDER`, nothing written.
- Document IDs and chunk IDs pass through unchanged; `get_chunk_context` on a returned ID
  works.
- Dashboard routes that call `registry.execute` still get real text.
- `retrieve_exhibit` with image output under masking → refused.
- Coverage test on the two entry points (above).
- No tool in the registry has a name or schema that changes `privacy.*` settings.

## Acceptance

- With `mcpMask = on`, a scripted session through the stdio bridge (search, read chunk,
  research report) returns no sentinel anywhere in the bytes the bridge receives.
- Pasting the session's final answer into `/privacy/reveal` gives back the real names.
- Latency added per call: under 50 ms p95 for a 20-result search (regex + case-DB list, no
  NER).
