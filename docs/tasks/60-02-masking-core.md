# Task 60-02 — `src/lib/privacy`: the masking core

**Parent:** [60-pii-masking.md](60-pii-masking.md) · **Status:** planned · **Size:** M ·
**Needs:** 60-01 go

## Build

1. `src/lib/privacy/policy.ts`
   - Reads Config: `privacy.mode` (`off|observe|enforce`, default `off`),
     `privacy.types` (type → `mask|keep`, defaults from the parent doc table),
     `privacy.allowList` (strings and regexes kept as-is), `privacy.nerMode`
     (`quantized|off`), `privacy.judges` (`keep|mask`).
   - Add the keys to `AppConfig`, `getConfig()`, `updateConfig()` and `toPublicConfig()`.
2. `src/lib/privacy/key.ts`
   - `getPrivacyKey()`: reads `privacy.hmacKey` from the active profile's Config; creates it
     with `crypto.randomBytes(32)` on first use. Add the key to the secret list so
     `toPublicConfig` and `?key=` never return it (see `config-route-masking.test.ts`).
3. `src/lib/privacy/session.ts`
   - `scopeKey(caseIds: string[])` → sorted, joined.
   - `stableId(type, value, scope)` → 8 base-36 chars of HMAC-SHA256; re-roll when it starts
     with `case|file|ref|ticket` or has 7+ digits in a row.
   - One lazily built rehydra anonymizer per process (NER loads once), registry with our
     recognizers (60-03).
4. `src/lib/privacy/masker.ts`
   - `maskMessages(messages, ctx) → { messages, map, counts }`
   - `restoreText(text, map) → { text, unrestored }`
   - `ctx = { scope, caseIds, destination }`.
   - `off`: returns input untouched, no imports run (lazy `import()` only inside `observe`
     and `enforce`).
   - `observe`: detect, count, return input untouched.
   - `enforce`: mask; any throw becomes `PrivacyError('MASK_FAILED')`. Callers must not
     catch it and send raw text.
5. `src/lib/privacy/destination.ts`
   - `isCloudDestination({ provider, baseURL?, endpointSource? })`: true for `anthropic`,
     OpenAI-compatible cloud hosts, OpenRouter, and any fleet endpoint with
     `source === 'cloud'`; false for Ollama hosts on localhost, LAN and the NetBird range.
6. `src/lib/privacy/audit.ts`
   - Writes `{ at, path, destination, mode, counts by type, unrestored }` to the existing
     `ActionLog` (no values). Used by 60-07.

## Tests (`src/lib/privacy/__tests__/`)

- `off` makes no calls into rehydra (spy on the dynamic import).
- Same value, same scope → same id across calls; different scope → different id.
- Re-roll rule: forced HMAC outputs that start with `case` or hold 7 digits get re-rolled.
- `enforce` with a throwing recognizer → `PrivacyError`, never raw text.
- `toPublicConfig` never contains `privacy.hmacKey`.
- Destination table: one case per row of `isCloudDestination`.

## Done when

All tests pass, `npx tsc --noEmit` is clean for `src/lib/privacy`, and nothing outside
`src/lib/privacy` and the config files changed.
