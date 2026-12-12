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

- the exact tag;
- spacing and quote changes (`<PII type='PERSON' id='p7' />`, `< PII …>`);
- a closed form (`<PII …></PII>`);
- the bare form the model may write (`[[p7]]`, `PERSON:p7`, `PII p7`).

Anything left that still looks like a tag counts as `unrestored`. It stays visible, and the
audit log records the count. Do not guess a value.

## 3. JSON mode

`callLLMJson` and `jsonSchema` calls parse the reply as JSON. The default XML tag has double
quotes, which a model may not escape inside a JSON string.

- rehydra's `tagFormat` cannot drop the quotes (60-01 findings). Option: rewrite each tag
  to a quote-free form (`[[PERSON:p7]]`) after masking and back before `rehydrate()`. Use it
  only if 60-01 item 9 shows models keep it better than the default.
- Restore **after** `JSON.parse`, by walking every string value (keys too), so a restored
  name with a quote or backslash cannot break the JSON.

## 4. System line

Each masked call gets one extra system line, placed after the existing system prompt so the
prompt-cache prefix does not change:

> Some values are replaced with placeholders like [[PERSON:p7]]. Copy placeholders exactly as
> written. Never guess or invent the real value behind one.

## 5. Stored output

- Chat history, deep-search results, drafts and MCP results are stored **restored**, as
  today.
- Placeholders never reach the database. Test this with a grep of the test DB after the
  round-trip test.

## Done when

The stream tests pass at every split point. A synthetic deep-search run with `enforce` shows
real names in the UI and zero `unrestored` for the default model.
