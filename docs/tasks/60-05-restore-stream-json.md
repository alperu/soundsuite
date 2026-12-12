# Task 60-05 — Restore placeholders in streams, text and JSON

**Parent:** [60-pii-masking.md](60-pii-masking.md) · **Status:** planned · **Size:** M ·
**Needs:** 60-04

rehydra's streaming API masks an input stream. It does not claim to restore a tag that a model
splits across output tokens, so we build that part.

## 1. Stream restore — `src/lib/privacy/stream-restore.ts`

- `createStreamRestorer(map)` returns `{ push(chunk): string, end(): string }`.
- It emits text at once, except from a possible tag start (`<PII`, or `[[` with the chosen
  format) until the tag closes or 200 characters pass. Then it emits the restored value, or
  the raw text if the tag is unknown.
- `streamAI` passes every `token` event through it and calls `end()` before `done`. The
  `done` event's full `content` is restored with `restoreText`.

Tests: one tag split at every character position; two tags back to back; a `<` that is not a
tag (`a < b`); a stream that ends inside a tag.

## 2. Lenient matcher — inside `restoreText`

Accept, for IDs in the current map only:

- the exact tag `[PERSON k9x2]`;
- case and separator changes (`[Person k9x2]`, `[PERSON:k9x2]`, `[ PERSON k9x2 ]`);
- the XML form, in case a model echoes rehydra's own (`<PII type="PERSON" id="k9x2"/>`);
- the bare form (`PERSON k9x2`, `k9x2` next to a type word).

The spike (60-01) saw none of these drifts in its small test; keep the matcher as a safety net.

Check that `[PERSON k9x2]` does not clash with the app's own bracket syntax: the citation
parser (`[doc:… p.4]`) and the markdown renderer (`[text]` before `(url)` makes a link).
Add a test for each.

Anything left that still looks like a tag counts as `unrestored`. It stays visible, and the
audit log records the count. Do not guess a value.

## 3. JSON mode

`callLLMJson` and `jsonSchema` calls parse the reply as JSON. The default XML tag has double
quotes, which a model may not escape inside a JSON string.

- **Decided by the spike (60-01 item 9):** use `[PERSON k9x2]` for every masked call.
  rehydra's `tagFormat` cannot drop the quotes, so rewrite each tag to the bracket form after
  `anonymize()` and back before `rehydrate()`. The XML form broke JSON once (Gemini); the
  bracket form did not, across 6 models in one short test.
- A thinking model can stop mid-placeholder when it runs out of tokens. Hold back a partial
  `[TYPE id` at the end of the stream, drop it, and count it as `unrestored`.
- Raise `max_tokens` for masked calls to thinking models (900 gave empty or cut replies).
- Restore **after** `JSON.parse`, by walking every string value (keys too), so a restored
  name with a quote or backslash cannot break the JSON.

## 4. System line

Each masked call gets one extra system line, placed after the existing system prompt so the
prompt-cache prefix does not change:

> Some values are replaced with placeholders like [PERSON k9x2]. Copy placeholders exactly as
> written. Never guess or invent the real value behind one.

## 5. Stored output

- Chat history, deep-search results, drafts and MCP results are stored **restored**, as
  today.
- Placeholders never reach the database. Test this with a grep of the test DB after the
  round-trip test.

## Done when

The stream tests pass at every split point. A synthetic deep-search run with `enforce` shows
real names in the UI and zero `unrestored` for the default model.
