# Task 60-04 — Put the masker on every cloud chat path

**Parent:** [60-pii-masking.md](60-pii-masking.md) · **Status:** planned · **Size:** M ·
**Needs:** 60-02 (60-03 can land in parallel)

## Where to wire it

| Path | File | Hook point |
|---|---|---|
| Streamed chat | `src/lib/ai/ai-provider.ts` `streamAI` | before `streamWithAnthropic` / `streamWithOpenAICompatible`; restore in the yielded events (60-05) |
| One-shot chat | same file, `completeAI` | before each cloud branch; restore `content` |
| Fleet cloud fallback | `completeAI` → `src/lib/openrouter/client.ts` `chat()` | gate on `ep.source === 'cloud'`, not on `req.provider` |
| RLM | `src/lib/ai/stream-rlm.ts` (the three `fetch(.../v1/chat/completions)` calls) | wrap when the resolved endpoint is the OpenRouter sandbox; one scope for all rounds |

Do it at these four points only. Do not add masking in each caller (deep search, draft chat,
MCP tools …): one boundary is easier to test and harder to bypass.

## Scope plumbing

`AICompletionRequest` gets an optional `privacy?: { caseIds: string[] }`. Callers that know
their cases pass it (deep search, draft chat, MCP tools with `caseId`/`caseIds`). Without it,
the scope is `global`: DB-list recognizers are skipped, regex and NER still run.

Find every caller with `rg -n "streamAI\(|completeAI\(|callLLM\(|callLLMJson\(" src` and add
the case IDs where the caller has them.

## Behaviour

- `off`: no change, no import of `src/lib/privacy` beyond a cheap mode read (cache the mode
  for 5 s).
- `observe`: mask in memory, log counts, send the original.
- `enforce`: send masked messages and add the system line from 60-05. A `PrivacyError` stops
  the request; the UI shows "Blocked: could not mask private data before sending to <host>."

## Tests

- A fake cloud provider (mock `fetch` / SDK) records request bodies. With `enforce`, the body
  holds placeholders, not the planted values.
- `provider: 'ollama'` with a local host: body unchanged.
- `provider: 'ollama'` with the fleet router returning `source: 'cloud'`: body masked.
- RLM: three rounds, same value → same placeholder in all three.
- `off`: request bodies byte-identical to today's.

## Done when

The four hook points are covered by tests and the existing AI tests still pass.
