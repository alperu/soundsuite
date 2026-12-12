# Task 60-07 — `/admin/privacy`: settings, preview, counts

**Parent:** [60-pii-masking.md](60-pii-masking.md) · **Status:** planned · **Size:** S–M ·
**Needs:** 60-02

## Page

Add a `privacy` tab to `src/components/admin-dashboard.tsx` (`TabKey`) with a new
`src/components/admin-privacy.tsx`.

1. **Mode:** Off / Observe / Enforce, with one line each on what happens. Enforce shows what
   it changes: cloud embeddings use stand-ins (D1), rerank is masked (D2), MCP results are
   masked (D4, own switch `privacy.mcpMask`, see 60-10).
2. **Types:** a table of the types from the parent doc, each with Mask / Keep. Judges have
   their own switch.
3. **Allow list:** strings and patterns that are never masked (court names, firm name of the
   user, …). Validate regexes before saving.
4. **Detection:** NER quantized / off. Model status (downloaded, size, path) with a
   Download button that calls rehydra's `downloadModel`.
5. **Preview:** paste text, pick a case, press Preview. Shows the masked text as the cloud
   would see it, with each placeholder coloured by type, and a count per type. Runs on the
   server, sends nothing out, stores nothing.
6. **Activity:** last 7 days from the audit log: calls masked, counts by type, calls blocked,
   `unrestored` tags. Types and counts only, never values.

## API

- `GET/POST /api/admin/privacy` — read / save the `privacy.*` config. Admin only
  (`requireAdminApiAccess`). Never returns `privacy.hmacKey`.
- `POST /api/admin/privacy/preview` — `{ text, caseIds }` → `{ masked, counts }`.
- `GET /api/admin/privacy/activity` — aggregated counts.

## Tests

- Config route never returns the key (extend `config-route-masking.test.ts`).
- Preview masks a synthetic fixture and makes no outbound request (fetch spy).
- A non-admin request gets 401/403.

## Done when

An operator can switch modes, preview a paste, and see counts, without reading logs.
