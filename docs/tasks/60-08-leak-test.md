# Task 60-08 — Leak test: prove nothing private goes out

**Parent:** [60-pii-masking.md](60-pii-masking.md) · **Status:** planned · **Size:** M ·
**Needs:** 60-04, 60-05 (60-06 for the embed/rerank rows)

This is the test that tells us the feature works. Unit tests on recognizers do not.

## Fixture

A synthetic case in a temp profile (`SS_DATA_ROOT` pointing at a temp dir):

- 3 short synthetic PDFs or text documents with planted **sentinels**: 2 person names, 1
  organisation, 1 SSN, 1 TC Kimlik No, 2 phones (US, TR), 2 addresses (US, TR), 1 email,
  1 cause number, 1 date of birth.
- `Person`, `PersonRole` and `Case` rows that list the same people and cause number.
- Each sentinel is unusual enough that it cannot appear by chance (for example
  `Zebulon Quarterfield`).

## Capture

Replace `global.fetch` and the Anthropic / OpenAI SDK transports with a recorder that stores
every request body sent to a host outside localhost / LAN / NetBird, and answers with a
canned reply that echoes the placeholders it received (so the round trip can be checked).

## Flows to run, with `privacy.mode = enforce`

1. Deep search over the case (streamed).
2. Draft chat turn, and `describe-page` on a document whose file name holds a sentinel name.
3. MCP `routed` tool that uses `callLLMJson` (for example `extract_entities`): both its
   cloud call **and** the bytes the stdio bridge receives hold no sentinel (60-10).
4. RLM run with the sandbox set to cloud-only (mocked endpoint).
5. Rerank (D2: masked).
6. Indexing one document (cloud embeddings) and one search query that names a sentinel
   person: both embedding bodies hold stand-ins, and the query's stand-in equals the chunk's.

## Assertions

- **Leak:** no captured body contains any sentinel, in any form: original, lower case,
  ALL CAPS, without dashes or spaces.
- **Round trip:** the text the user gets back contains the sentinels the canned reply
  referred to, and no placeholder.
- **Citations:** citation markers and document IDs in the answer resolve.
- **Logs:** captured app log lines contain no sentinel.
- **Database:** no placeholder string is stored in chat history or drafts.
- **Off:** with `privacy.mode = off`, the same run captures the sentinels (proves the test
  can see a leak).

## Live check (manual, after 60-09 deploy)

Run one deep search on a real case on the server in `observe` mode and compare the audit
counts with what a person sees on the page. Keep the output in the scratchpad, never in the
repo.

## Done when

The test runs in `npm test`, fails when masking is turned off, and passes with it on.
