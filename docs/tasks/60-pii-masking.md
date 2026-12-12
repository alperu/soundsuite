# Task 60 — Mask private data before it goes to a cloud AI, restore it on the way back

**Date:** 2026-12-12 · **Status:** paused by the operator on 2026-12-12. Docs and tasks only;
no code on main.

## Resume here

- Done: plan, tasks 60-01 to 60-11, spike 60-01 ([findings](60-01-findings.md)).
- Decided: D1–D6 (table below), placeholder form `[TYPE id]`.
- Open decision: NER in v1 or not (recommended: not; see findings, "Recommendation").
- Spike code: branch `spike/60-rehydra` (rehydra dep, Jest and Next config, lockfile fix
  for the `tokenizers` entries). A worktree for it may still exist at
  `../court-lens-mcp-spike60`; remove with `git worktree remove ../court-lens-mcp-spike60`.
- Next task to start: 60-02 (masking core), then 60-03.

No case names, cause numbers, party names or file names appear in this document. Every
example value is synthetic.

## The ask

> When there is private data, send it to the AI as placeholder text, and map it back when we
> read the answer. Use a library that already does this in TypeScript. We need social security
> numbers, TC Kimlik numbers, phone numbers and addresses as well.

Before this task, nothing in the repo did this. A search of every branch, worktree, stash, the
`docs/` folder, `~/Code` and past Claude session logs found only one line:
`docs/roadmap-docker-mcp.md:348` ("PII redaction on tool arguments"), a one-way idea for the
Docker MCP Gateway that was never built.

## What it does, in one picture

```
 case text ──► [ mask ] ──► "…<PII type="PERSON" id="p7"/> filed on…" ──► cloud model
                  │                                                         │
                  └── map: p7 → real name (stays on this machine)           │
                                                                            ▼
 answer shown ◄── [ restore ] ◄── "…<PII type="PERSON" id="p7"/> asks the court…"
```

The cloud provider sees placeholders. The person using Sound Suite sees real names. The map
never leaves the machine.

## Library choice: `rehydra`

- Repo: <https://github.com/rehydra-ai/rehydra-sdk> · npm: `rehydra` · MIT · TypeScript.
- Checked on 2026-12-12: v0.17.0 (2026-11-19) on both GitHub and npm, 117 stars, 9
  contributors, one npm maintainer.
- It detects with regex (structured data) and a local ONNX NER model (names, organisations,
  places). It replaces each value with a tag such as `<PII type="PERSON" id="1"/>`, keeps an
  encrypted map, and restores with `rehydrate()`.
- Other candidates were weaker: `akazah/prompt-anonymizer` is an app, not a library;
  `A-Som-Dev/ainonymous` has no commits since April; `mehrantsi/privacy-guard` is tied to
  Cloudflare; `redactable` and `ctxproxy` are Python.

### What is verified and what is not

| Claim | State | Source / how to check |
|---|---|---|
| Pure ESM package (`"type": "module"`) | verified | its `package.json` |
| Built-in `CASE_ID` takes ZIP codes and any 11-digit number | verified by test: leave it out of the policy | [60-01-findings](60-01-findings.md) |
| `tagFormat` cannot remove the double quotes in `type="…" id="…"` | verified | its types; [60-01-findings](60-01-findings.md) |
| Install pulls `onnxruntime-node` 1.31.1 (optional dep), nested; loaded only when NER is on | verified by test | [60-01-findings](60-01-findings.md) |
| Works in Jest (after `transformIgnorePatterns`) and `next build` standalone (as an external) | verified by test | [60-01-findings](60-01-findings.md) |
| NER model is not trained on Turkish | verified (model card) | [60-01-findings](60-01-findings.md) |
| Six cloud models keep `[PERSON k9x2]` placeholders intact; XML form broke JSON once | verified by test ($0.46) | [60-01-findings](60-01-findings.md) |
| v1 without NER: regex + recognizers + case-DB list, ~1 ms per page | **recommended, operator to decide** | [60-01-findings](60-01-findings.md) |
| Needs `onnxruntime-node ^1.17` (peer, optional) | verified | its `package.json` |
| We resolve `onnxruntime-node` **1.14.0** today (through `@xenova/transformers`) | verified | `node -e "require('onnxruntime-node/package.json').version"` |
| Its SQLite store needs `better-sqlite3 ^11`; we ship `^12.9` | verified | both `package.json` files |
| Custom regex recognizers: `createCustomIdRecognizer`, `RegexRecognizer` subclass, registry | verified | docs: Custom Recognizers |
| Built-in regex covers email, phone, IBAN, BIC, card, IP, URL; addresses are UK and French only | verified | README, Custom Recognizers |
| `rehydrate(text, piiMap)` needs the tag to come back unchanged | verified | docs: Rehydration |
| Stable caller-chosen IDs through `existingPiiMap` (`[0-9a-z]+`), map key `TYPE_id` | verified by test | [60-01-findings](60-01-findings.md) |
| Streaming API (`createAnonymizerStream`, `SentenceBuffer`) masks an **input** stream | verified | docs: API Reference › Streaming |
| It restores a tag split across output tokens of our own stream | **not verified** — the streaming API does not claim it; plan our own buffer (60-05) | spike 60-01 |
| A custom recognizer may emit `PERSON` / `ORG` | verified, when the policy enables the type | [60-01-findings](60-01-findings.md) |
| NER model covers Turkish text | **not verified** | spike 60-01 (model card) |
| Where the ~280 MB model downloads from and caches; works offline in the Linux image | **not verified** (`autoDownload: false` exists) | spike 60-01 |
| Loads under Jest, `next build` and the Docker image next to our ONNX runtime | **not verified** | spike 60-01 |

If the spike fails on the native ONNX conflict, the fallback is: use rehydra **without NER**
(regex and our own recognizers only), and run NER through the embedding/sidecar stack later.
Names from the case database (below) still give strong coverage without NER.

## Threat model

**It protects against:** a cloud AI provider (Anthropic, OpenAI, OpenRouter and the hosts
behind it, Gemini, Groq, xAI) storing, logging, training on or leaking the identities in a
case: names, ID numbers, phones, addresses, emails, cause numbers.

**It does not protect against:**

- Facts that are not identifiers. Dates, amounts, events and the story of the case still go
  out. A determined reader can sometimes re-identify a case from its facts.
- Images. rehydra does not scrub images. Today no image goes to a cloud model: OCR is local
  (D3). If a cloud vision path is ever added, it must be blocked in `enforce` mode.
- Vectors. Text sent to a cloud embedding model cannot be restored, only masked (see 60-06).
- Text the user types into their MCP client (for example Claude Desktop). Tool results are
  masked (D4, [60-10](60-10-mcp-result-masking.md)); what the user types is not.
- A compromise of this machine. The map and its key live here.
- Prompt injection inside a document. Masking is not a guard against it.

## Scope: every path where case text leaves the machine

Gate on the **resolved destination**, not on the provider name the caller asked for:
`completeAI` sends an `ollama` request to OpenRouter when the fleet router returns a cloud
endpoint (`src/lib/ai/ai-provider.ts`, `ep.source === 'cloud'`).

| # | Path | Code | Text that goes out | Can restore? | Plan |
|---|---|---|---|---|---|
| 1 | Chat, streamed | `streamAI` in `src/lib/ai/ai-provider.ts` (deep search, AI search, draft chat, axon generate) | prompts with chunk text | yes | mask + restore (60-04, 60-05) |
| 2 | Chat, one-shot | `completeAI` (MCP `callLLM`/`callLLMJson`, summarizer, tag-fill, draft transform) | prompts with chunk text | yes | mask + restore, JSON aware |
| 3 | Chat via fleet cloud fallback | `completeAI` → `openrouter/client.ts` `chat()` | same | yes | same wrapper, at `chat()` |
| 4 | RLM rounds | `src/lib/ai/stream-rlm.ts` raw `fetch` to `${endpoint}/v1/chat/completions` (OpenRouter sandbox when `rlm` is cloud-only) | case text and code | yes | mask + restore per round, same session |
| 5 | Embeddings | `openrouter-embedding-provider.ts`, `openai-embedding-provider.ts` | every chunk at index time, every query | not needed (a vector comes back) | **decided (D1):** mask with plain-text stand-ins, profile-wide, query masked the same way |
| 6 | Rerank | `rerankDocuments` in `openrouter/client.ts` via `search/reranker.ts` | query + passages | not needed (returns scores) | **decided (D2):** mask both sides the same way |
| 7 | OCR and page description | OCR: `ollama-ocr-engine.ts` via the fleet router (`ocr` is GPU-only, no cloud branch). `src/app/api/draft/describe-page` sends the page **text and file name** (not the image) through `streamAI` | OCR: nothing. describe-page: page text, file name | yes | **decided (D3):** OCR stays local, nothing to do. describe-page is covered by path 1; the file name is masked with the message |
| 8 | MCP tool results | `api/mcp/execute/route.ts`, `mcp/mcp-server.ts` → the user's MCP client | evidence text, file names, research reports | args unmasked on the server; human uses the Reveal page | **decided (D4):** mask in v1, [60-10](60-10-mcp-result-masking.md) |
| — | Ollama on a sidecar / localhost | `streamWithOllama`, `completeWithOllama` | — | — | not masked: it stays inside our network |

The live server runs embeddings **cloud-only** today, so path 5 already sends raw chunk text
to OpenRouter. D1 (decided 2026-12-12): keep cloud embeddings, and send masked text.

## Types and policy

Masking everything the NER model finds would harm legal reasoning: the model must still read
court names, statutes and case-law citations. Each type gets a policy: **mask**, **keep**, or
**operator choice**.

| Type | Example (synthetic) | Detect with | Default |
|---|---|---|---|
| Person name | Jane Q. Roe | case DB list (60-03) + NER | mask |
| Organisation (a party) | Acme Widgets LLC | case DB list + NER | mask |
| US SSN | 078-05-1120 | custom recognizer + range check | mask |
| TC Kimlik No | 10000000146 | custom recognizer + check digits | mask |
| Phone, US | (555) 555-0100 | built-in + custom | mask |
| Phone, TR | +90 532 000 00 00 | custom | mask |
| Address, US | 100 Example St, Springfield, ST 00000 | custom + NER `LOCATION` | mask |
| Address, TR | Örnek Mah. Deneme Cad. No:1 D:2, Çankaya/Ankara | custom + NER | mask |
| Email | jroe@example.com | built-in | mask |
| Cause / case number | 00-0000-XX | case DB (`Case.caseNumber`) + custom | mask |
| Bar number | 00000000 | case DB (`Person.barNumber`) | mask |
| Date of birth (a date next to "DOB", "born", "doğum") | 01/01/1980 | custom, context words | mask |
| Other dates | filed 2026-01-05 | — | **keep** (deadlines need them) |
| Court name | Court of Appeals for the Example District | allow list | **keep** |
| Judge name | Hon. A. Example | case DB (`Person.tags.judge`) | operator choice (D5) |
| Case-law citation | Roe v. Example, 000 S.W.3d 000 | allow list (citation pattern) | **keep** |
| Statute | Example Code § 0.000 | allow list | **keep** |
| City / county / state alone | Example County | — | **keep** |
| Our own markers | `[doc:abc123 p.4]`, chunk ids, document ids | allow list (protected spans) | **keep — must never be masked** |

The last row matters. The README warns that runs of 7+ digits and `case`/`ref`/`file`
prefixes look like IDs to the built-in recognizers. Deep search and the MCP tools cite with
document and chunk IDs. If those are masked, citations break.

### Check rules (for the custom recognizers)

- **TC Kimlik No.** 11 digits, first digit not 0.
  `d10 = ((d1+d3+d5+d7+d9) × 7 − (d2+d4+d6+d8)) mod 10`, `d11 = (d1+…+d10) mod 10`.
  Source opened 2026-12-12: <https://www.tcknvkn.com/nasil-calisir>. Synthetic valid example:
  `10000000146`.
- **US SSN.** `AAA-GG-SSSS`, with or without dashes. Area is not 000, 666 or 900–999; group
  is not 00; serial is not 0000. Task 60-03 confirms this against the SSA randomization
  notice before coding. Bare 9-digit numbers match only next to context words ("SSN",
  "Social Security"), because many other 9-digit numbers exist in court records.

## Design

### Where it sits

One module, `src/lib/privacy/`, used at the outbound boundary:

```
src/lib/privacy/
  masker.ts          maskForCloud(text | messages, scope) / restore(text, scope)
  session.ts         one rehydra session per scope; stable ids
  recognizers/       ssn.ts, tc-kimlik.ts, phone-us.ts, phone-tr.ts, address-us.ts,
                     address-tr.ts, case-entities.ts (DB list), protected-spans.ts
  policy.ts          type → mask | keep; reads Config
  stream-restore.ts  restores tags in a token stream (holds back a partial tag)
  destination.ts     isCloudDestination(provider, resolvedEndpoint)
```

`streamAI`, `completeAI`, `openrouter/client.ts` `chat()` and the RLM fetch call
`maskForCloud` just before the request and `restore` on the reply, but only when
`isCloudDestination` is true.

### Scope and stable placeholder IDs

The scope is the set of case IDs a request works on (sorted, joined). One scope gives one
stable ID for one real value, across every request and every round. This matters because:

- deep search reuses a shared prompt prefix with Anthropic prompt caching (`cacheTtl`); a
  per-call counter would change the prefix and lose every cache hit;
- RLM runs many rounds, and the model must see the same placeholder each round;
- multi-turn chat must keep "p7" meaning the same person.

ID = first 8 base-36 characters of `HMAC-SHA256(profileKey, scope + type + normalised value)`,
seeded through `existingPiiMap`. IDs must not start with `case`, `file`, `ref` or `ticket`,
and must not contain 7+ digits in a row (README warning); the generator re-rolls if so.

### Do we store the map?

Two options; the spike picks one.

- **A — recompute (preferred).** The map is rebuilt for each request from the text being
  sent, the case DB list and the HMAC. Restore uses the map of that request. Nothing is
  stored, so the SQLite peer conflict does not matter. A placeholder can come back in a later
  turn of the same chat when that turn sends the value again. Chat history is stored
  **restored** (real names), as today, so each new turn re-masks it.
- **B — store.** Keep the encrypted map per scope in the profile DB (new Prisma table, our
  own storage provider, not rehydra's SQLite one). Needed only if the model may bring back a
  placeholder whose value is not in the current request.

### Key

One key per profile: `privacy.hmacKey` in the profile `Config` table, made on first use with
`crypto.randomBytes(32)`, write-only over HTTP like the other keys (`toPublicConfig` masks
it). Switching profile switches the key. Losing it only changes future IDs; with option A
nothing old needs it.

### Modes

`privacy.mode` = `off` | `observe` | `enforce`. Default `off`.

- `observe`: detect and count, send unmasked, log types and counts only. Use it to tune the
  policy on real data without risk to answers.
- `enforce`: mask and restore. **Fail closed**: if masking throws (model missing, recognizer
  error), the cloud call is refused with a clear error, as the MCP `local` profile does today.
  It never falls back to sending raw text.

Logs and the audit table carry type names and counts, never values (CLAUDE.md privacy rule).

### Restoring the reply

- **Text and streams:** `stream-restore.ts` holds back output from an opening `<PII` (or the
  chosen tag start) until the tag closes, then emits the restored value. Tested with the tag
  split at every byte position.
- **Model drift:** the model may change a tag (`<PII type="PERSON" id="p7">`, extra spaces,
  `PII p7`). A lenient matcher accepts the known variants for IDs in the current map. A tag it
  cannot restore stays visible and is counted, so we can measure it.
- **JSON mode:** the tag has double quotes, which can break JSON strings, and `tagFormat`
  cannot remove them (spike). Restore after `JSON.parse` by walking string fields, or
  rewrite tags to a quote-free form ourselves before sending. The spike measures which one
  models keep best.
- **System prompt:** every masked call gets one line: "Text contains placeholders like
  [[PERSON:p7]]. Copy them exactly. Never guess the real value."

### Known entities from the case database

The DB already lists who is in a case: `Person.displayName`, `Person.email`,
`Person.barNumber` (through `PersonRole` scoped to the case or its motions), `Case.name` and
`Case.caseNumber`. These become exact-match recognizers, run before NER, with:

- case-insensitive and ALL-CAPS matching (captions are often upper case);
- surname-only and "Last, First" forms for persons;
- the cause number with and without spaces and dashes.

When the list is empty and NER is not available, `enforce` mode refuses the call (fail
closed) unless the operator chose "regex only" in the admin page.

## Decisions for the operator

Each has a recommended default. Answer before 60-06 starts.

| # | Question | Recommended default |
|---|---|---|
| D1 | Cloud embeddings send raw chunks. | **Decided by the operator, 2026-12-12:** keep cloud embeddings. Mask chunks and queries with plain-text stand-ins (no tags), with one profile-wide mapping, then re-index. See [60-06 §D1](60-06-non-chat-paths.md). |
| D2 | Rerank sends query and passages. | **Decided by the operator, 2026-12-12:** mask both with the same scope. Scores only come back. |
| D3 | Page images to a vision model. | **Decided by the operator, 2026-12-12:** OCR runs locally, so no image leaves the machine. Code check: `ocr` is a GPU-only fleet role with no cloud branch; `describe-page` sends text, not the image, and goes through `streamAI` (path 1). |
| D4 | MCP tool results go to the user's cloud client. | **Decided by the operator, 2026-12-12:** mask in v1. Profile-wide placeholders, tool arguments unmasked on the server, local Reveal page, admin-only switch. See [60-10](60-10-mcp-result-masking.md). |
| D5 | Judge names. | **Decided by the operator, 2026-12-12:** keep (public officers). Operator can switch to mask. |
| D6 | Store the map (B) or recompute (A). | **Decided by the operator, 2026-12-12:** chat recomputes per request (A); MCP stores (B, 60-10), because regex-found values cannot be recomputed. Revisit chat if the spike shows models bring back tags from earlier turns. |

## Tasks

| Task | What | Depends on |
|---|---|---|
| [60-01](60-01-rehydra-spike.md) | Spike: install, ESM/Jest/Next/Docker, ONNX conflict, NER languages, tag survival per model | — |
| [60-02](60-02-masking-core.md) | `src/lib/privacy` core: scope, stable IDs, policy, modes, key, fail closed | 60-01 |
| [60-03](60-03-recognizers.md) | Recognizers: SSN, TC Kimlik, phones US/TR, addresses US/TR, DOB, case-DB list, protected spans | 60-02 |
| [60-04](60-04-outbound-chat-boundary.md) | Wire `streamAI`, `completeAI`, `chat()`, RLM through the masker; destination check | 60-02 |
| [60-05](60-05-restore-stream-json.md) | Restore: stream buffer, lenient matcher, JSON mode, system prompt line | 60-04 |
| [60-06](60-06-non-chat-paths.md) | Embeddings (D1), rerank (D2), OCR/images (D3) | 60-03, 60-04 |
| [60-07](60-07-admin-ui-audit.md) | `/admin/privacy`: mode, types, allow list, preview, counts | 60-02 |
| [60-08](60-08-leak-test.md) | Leak test: capture every outbound body, sentinel names, round trip | 60-04, 60-05 |
| [60-10](60-10-mcp-result-masking.md) | MCP results masked, tool args unmasked, `PrivacyToken` store, Reveal page | 60-02, 60-03 |
| [60-11](60-11-claude-code-plugin.md) | Claude Code plugin: prompt guard, result check, file guard, local reveal | 60-10 |
| [60-09](60-09-rollout.md) | Observe on the server, tune, then enforce; docs; deploy | all |

## Acceptance (the whole task)

1. **Leak test passes.** With `enforce` on, a deep search, a draft chat, an MCP `routed`
   analysis tool, an RLM run, a rerank, indexing (embeddings) and a search query over a synthetic case
   send **zero** bodies to any cloud host that contain a sentinel name, SSN, TC Kimlik No,
   phone, address, email or cause number from that case.
2. **Round trip passes.** The answers the user sees contain the real values and no
   placeholder, for the same flows. A placeholder left in an answer fails the test.
3. **Citations survive.** Deep-search citations and MCP evidence IDs resolve as before.
4. **Fail closed.** With the NER model removed and `enforce` on, a cloud call is refused;
   with Ollama it still works.
5. **Cost of `off` is zero.** With `privacy.mode = off`, no masking code runs and the
   existing test suite passes unchanged.
6. **No value in logs.** Grep of app logs after the leak test finds no sentinel value.

## Privacy rules for this work

All fixtures are synthetic (`Jane Q. Roe`, `Acme Widgets LLC`, `00-0000-XX`, `10000000146`,
`078-05-1120`). Real-PDF checks read their path from an env var and skip when it is unset.
Debug output with real case data stays in the conversation or the scratchpad.
