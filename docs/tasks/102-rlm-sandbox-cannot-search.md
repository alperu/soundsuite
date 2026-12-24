# The RLM sandbox cannot search, so it always adds 0 sources

**Status:** Proposed, for later (user, 2026-12-24) · **Effort:** M · **Priority:** P1 · **Created:** 2026-12-24
**Depends on:** nothing. See [`../ss-rlm-sandbox/README.md`](../ss-rlm-sandbox/README.md), "Retrieval tools"

Counts, field names and code citations only. No case data.

## Problem

Deep search asks the RLM to find more excerpts. The sandbox now answers, but the page says "RLM gathered 0
additional sources". It will say that every time.

One live run on 2026-12-24, after the 409 error was fixed:

| Measure | Value |
|---|---|
| Identity and key | Accepted. HTTP 200, no 409 |
| Time in the RLM step | 46.6 s of a 163 s search |
| Tools that Sound Suite offered | 2: `query_case_knowledge`, `query_case_graph` |
| Tool calls that came back | 0 |
| Answer | 3,859 characters. It goes to the "thoughts" panel, not to the report |
| Reported tokens | 0 in, 0 out. So the cost of the run is not shown |

**So the user waits 47 seconds, pays for the call, and gets no new source.**

## Cause

Verified in code and in the live log.

| Fact | Where |
|---|---|
| Sound Suite sends `tools` with each round | `src/lib/ai/stream-rlm.ts:942-958` |
| The sandbox does not read `tools`. It turns the messages into one text prompt | `docker/rlm-sandbox/server.py:308-330`, `:407-418` |
| Its own search tools are empty for both domains | `docker/rlm-sandbox/server.py:146-163` |
| No tool call means "final answer", so the run ends after round 1 | `src/lib/ai/stream-rlm.ts:1016-1022`, `:1080-1092` |
| The report is then written from the first set of sources only | `src/lib/search/deep-search.ts:2325-2350` |

The vLLM role `ss-rlm` does support tool calls. This task is about the sandbox only.

## Approach

**Option A, suggested: ask in text.** For the sandbox only, put the tool list and one exact call format in the
prompt. Sound Suite can already read tool calls written as text (`extractFallbackToolCalls`,
`stream-rlm.ts:1201`). Sound Suite then runs the search itself. No sidecar change, and no new open port.

**Option B: real tools in the sandbox.** Sound Suite offers its search over HTTP, and the sandbox calls it. This
is the original design. It needs an endpoint with a login, a new sandbox image, and a fleet update. Do it only if
option A is too weak.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Add the tools and the call format to the sandbox prompt. Say: ask for searches first, do not answer the question. | ☐ |
| 2 | Make sure a tool result reaches the next round. The sandbox keeps only `role` and `content`, so the call itself must be in the text too. | ☐ |
| 3 | Test with a fake sandbox: round 1 asks for two searches, round 2 ends. The new sources must reach the report. | ☐ |
| 4 | If the sandbox still asks for nothing, say "RLM did not search" in the page, not "gathered 0 additional sources". | ☐ |
| 5 | Set a time limit for the RLM step. Today a slow run delays every report. | ☐ |
| 6 | Find out why the token counts are 0 (`server.py:333-362`), so the cost shows. | ☐ |
| 7 | Run the same five questions with RLM on and off. Compare the number of new, useful sources and the time. **If it adds nothing useful, turn RLM off by default.** | ☐ |

## Risks

- The model may write a call in a wrong format. Then the run is as useless as today, but not worse.
- More rounds mean more time and more cost. Keep the limit of 4 rounds.
- New sources must keep correct RR and CR citations ([task 101](./101-lock-rr-and-cr-citations.md)).

## Acceptance

| Check | Expected | Today |
|---|---|---|
| Fake sandbox that writes two tool calls as text | 2 searches run, and new sources reach the report | Not tested |
| A live search on a question with thin first results | At least 1 new source | Fails: 0 |
| Sandbox answers with no tool call | The page says that RLM did not search | Fails |

## Also seen in the same log

Each of the 7 sub-queries logged `Per-chat search failed (non-fatal)`, `Table not initialized`. A chat with no
files of its own has no table. The search goes on, so this is noise in the log. Make it silent for that case.
