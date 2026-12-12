# Task 60-06 — Embeddings, rerank, page images, MCP results

**Parent:** [60-pii-masking.md](60-pii-masking.md) · **Status:** planned · **Size:** M ·
**Needs:** operator answers D1–D4, 60-04

These paths send case text to a cloud host but cannot use "mask, then restore the reply".
Each follows the decision table in the parent doc. Defaults are listed here; change them if
the operator decides otherwise.

## D1 — Cloud embeddings (`openrouter-embedding-provider.ts`, `openai-embedding-provider.ts`)

The live server embeds cloud-only, so every chunk goes to OpenRouter at index time and every
search query at search time.

Default: when `privacy.mode = enforce`,

- `createEmbeddingProvider` refuses a cloud provider (`openrouter`, `openai`, or `ollama` +
  `cloud-only` / `all-sources`) and throws `PrivacyError('CLOUD_EMBEDDING_BLOCKED')`;
- `/admin/embedding` shows a red notice and disables the cloud choices;
- the expected stamp (`expectedEmbeddingStamp`) follows, so the stale-model banner stays
  correct.

Alternative (if the operator wants cloud embeddings with masking): mask chunk text with the
same scope before embedding, and mask the query the same way. This needs a full re-index,
and names lose their meaning in the vectors. Measure retrieval quality on a synthetic set
before choosing it.

## D2 — Rerank (`rerankDocuments` in `openrouter/client.ts`)

Default: mask the query and every passage with the request's scope before the call. Only
scores come back, so there is nothing to restore. The same value gets the same placeholder in
query and passage, so the match survives.

## D3 — Page images (`src/app/api/draft/describe-page`)

Default: refuse in `enforce` mode with "Page images cannot be masked; use a local vision
model." Allow it when the vision model is local (Ollama).

## D4 — MCP tool results

Results go to the user's own MCP client (for example Claude Desktop), and its model is a
cloud model. The client has no map.

Default for v1: do not mask MCP results. Document this in `public/docs/install-mcp.md`.

Later (separate task): an opt-in per-session `maskResults: true`. The client then gets
placeholders, and a `privacy_restore` tool restores a final text on the server, for the
human. The local `mcp-proxy` on :9191 could also restore before display.

## Tests

- `enforce` + cloud embedding config → `createEmbeddingProvider` throws; with local Ollama it
  builds.
- Rerank body holds placeholders; the order of the returned scores is used as before.
- `describe-page` with a cloud vision model in `enforce` → 4xx with the message.

## Done when

Each path follows its decision, with tests, and the parent doc's scope table shows the final
decision.
