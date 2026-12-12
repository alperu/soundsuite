# Task 60-06 — Embeddings, rerank, page images, MCP results

**Parent:** [60-pii-masking.md](60-pii-masking.md) · **Status:** planned · **Size:** M ·
**Needs:** operator answers D2 and D4 (D1, D3 decided), 60-03, 60-04

These paths send case text to a cloud host but cannot use "mask, then restore the reply".
Each follows the decision table in the parent doc. Defaults are listed here; change them if
the operator decides otherwise.

## D1 — Cloud embeddings (`openrouter-embedding-provider.ts`, `openai-embedding-provider.ts`)

**Decided by the operator (2026-12-12):** keep cloud embeddings. Send masked text, written as
plain text, not as tags.

The live server embeds cloud-only, so every chunk goes to OpenRouter at index time and every
search query at search time. Only a vector comes back, so nothing is restored. What matters is
that (a) no private value goes out, and (b) retrieval still works.

### Plain-text stand-ins, not tags

An embedding model reads `<PII type="PERSON" id="k9x2"/>` as markup, not as a person. So for
embeddings each value is replaced by a **stand-in** that reads as normal language:

| Type | Stand-in (synthetic examples) | Why |
|---|---|---|
| Person | a fake full name from a fixed list, picked by HMAC: `Morgan Ellery` | keeps "this is a person" in the vector |
| Organisation | a fake company name from a list: `Northgate Supply LLC` | keeps "this is a company" |
| Address (US / TR) | a fake address of the same country shape: `12 Cedar Lane, Riverton` / `Lale Mah. Gül Sok. No:3, Merkez` | keeps "this is an address" |
| SSN, TC Kimlik, bar number | the type in words: `social security number`, `TC kimlik numarası`, `bar number` | digits carry no meaning in a vector |
| Phone, email | `phone number`, `email address` | same |
| Cause number | `cause number` | same |
| Date of birth | `date of birth` | same |

The same real value always gets the same stand-in, across all chunks and all queries.

### One mapping for the whole profile

Chat masking uses the request's case scope. Embeddings cannot: a chunk is embedded once, and a
later query may search any case. So embeddings use one **profile-wide** mapping:

- `standIn = list[ HMAC(profileKey, "embed:" + type + ":" + normalised value) mod list.length ]`;
- the known-entity list (60-03 §6) is taken from **all** cases in the profile, not one case;
- a stand-in that equals a real name in the profile's known-entity list is skipped (take the
  next list entry), so a stand-in can never collide with a real person;
- name forms map to one canonical value first (the spike showed full name and surname got
  different IDs), so `ROE`, `Jane Roe` and `Roe, Jane` all embed as the same stand-in.

### Query side

The search query goes through the same masker before it is embedded. A query that names a
real person becomes a query about that person's stand-in, which is what the chunks hold. So
"what did Jane Roe say about the house" still finds Jane Roe's chunks.

- Lexical/FTS search is local and keeps using the real text. Only the vector path changes.
- The chunk text stored in LanceDB stays **real**. Only the vector is computed from masked
  text. Evidence shown to the user and sent to chat (masked again by 60-04) is unchanged.

### Where the code goes

- `src/lib/privacy/stand-ins.ts`: lists (person names, company names, US and TR street and
  place words), `standInFor(type, value)`.
- `maskForEmbedding(texts: string[]) → string[]` in `masker.ts`.
- Wrap the cloud providers, not the pipeline: a small `MaskingEmbeddingProvider` decorator in
  `src/lib/ingestion/` that `createEmbeddingProvider` puts around the OpenRouter / OpenAI
  provider (and around `AllSourcesEmbeddingProvider` for the cloud half) when
  `privacy.mode = enforce`. Local Ollama is not wrapped.
- Fail closed: if masking throws, the batch fails and the document goes to `ERROR`; raw text
  is never sent.

### Stamp and re-index

Vectors from masked text differ from vectors from raw text. The stamp must show it, so the
"indexed with a different model" banner (fixed on 2026-12-12) asks for a re-index:

- `expectedEmbeddingStamp` and the decorator's `getModelName()` both add a suffix, for example
  `openrouter/qwen/qwen3-embedding-8b+mask1`;
- bump the suffix (`mask2`, …) when the stand-in lists or rules change in a way that changes
  vectors;
- the existing embedding-stamp test grows a row for the masked case.

### Measure before switching on

On a synthetic corpus (60-08 fixture, plus 50 synthetic questions that name people), compare
top-10 recall for: raw text, tags, stand-ins. Stand-ins should be close to raw. Record the
numbers in this file.

### Limits

- A name that no recognizer finds (not in the case DB, missed by NER) goes out as raw text.
  The audit log counts chunks with zero detections, so gaps show up.
- Adding a person to the case DB later does not change chunks embedded before. A re-index of
  that case fixes it; the admin page offers "re-index this case".

## D2 — Rerank (`rerankDocuments` in `openrouter/client.ts`)

Default: mask the query and every passage with the request's scope before the call. Only
scores come back, so there is nothing to restore. The same value gets the same placeholder in
query and passage, so the match survives.

## D3 — OCR and page images

**Decided by the operator (2026-12-12):** OCR is local, so it is not a problem.

Code check (2026-12-12):

- OCR runs through `src/lib/ingestion/ollama-ocr-engine.ts` and the fleet router. `ocr` is a
  GPU-only role (`GPU_ONLY_ROLES` in `src/lib/gpu/fleet-router.ts`); when no GPU is ready it
  pauses with `OcrNotReadyError`. It has no cloud branch.
- `src/app/api/draft/describe-page` does **not** send the page image. It sends the page text
  (from `PageCache` or LanceDB) and the document's **file name** to the chat model the user
  picks, through `streamAI`. 60-04 masks that like any chat call. The file name is part of the
  message, so names in it are masked too; add a test for that.

Guard for later: if a cloud vision path is ever added, `enforce` mode must refuse it, because
rehydra does not scrub images.

## D4 — MCP tool results

Results go to the user's own MCP client (for example Claude Desktop), and its model is a
cloud model. The client has no map.

Default for v1: do not mask MCP results. Document this in `public/docs/install-mcp.md`.

Later (separate task): an opt-in per-session `maskResults: true`. The client then gets
placeholders, and a `privacy_restore` tool restores a final text on the server, for the
human. The local `mcp-proxy` on :9191 could also restore before display.

## Tests

- `enforce` + cloud embedding → the provider is wrapped; the recorded request body holds
  stand-ins, not sentinels; the stamp ends in `+mask1`. Local Ollama is not wrapped.
- Same value in a chunk and in a query → same stand-in.
- A stand-in never equals a name in the known-entity list.
- Rerank body holds placeholders; the order of the returned scores is used as before.
- `describe-page` with a cloud chat model in `enforce`: the recorded body holds placeholders
  for names in the page text **and** in the file name.

## Done when

Each path follows its decision, with tests, and the parent doc's scope table shows the final
decision.
