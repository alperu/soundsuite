# Task 60-01 — Spike findings

# Part 1: library alone

**Date:** 2026-12-12 · rehydra 0.17.0 · Node 26 · NER **disabled** (regex only) ·
run in an isolated folder, not in the app. All input text was synthetic.

## Results

| # | Question | Result |
|---|---|---|
| 1 | Install | Installs cleanly. It pulls **`onnxruntime-node` 1.31.1** as an optional dependency (its postinstall needs approval). The app resolves 1.14.0 today, so the app would carry two native ONNX versions. Item 2 is still open. |
| 8 | Custom recognizer with `PERSON` / `ORG` | **Works**, but only when the policy enables the type: pass `regexEnabledTypes` and `enabledTypes` with `PERSON`, `ORG`. A `RegexRecognizer` subclass sets `type`, `name`, `patterns` and an optional `validate()`. |
| — | Built-in `CASE_ID` | **Too broad for us.** It took a 5-digit ZIP code and any 11-digit number, valid or not. Leave `CASE_ID` out of the policy and match cause numbers with our own recognizer. |
| — | TC Kimlik check digits | A `validate()` override works: `10000000146` is masked and `12345678901` is kept. |
| — | US SSN | A range-checked pattern works (`078-05-1120` masked). |
| — | Phones | The built-in rule masked both `(555) 555-0100` and `+90 532 000 00 00`. |
| — | US address | Partial: the built-in rule masked `100 Example St` but left `Springfield, IL 62701`. The custom recognizer in 60-03 is needed. |
| — | Turkish address | Not detected (expected). The custom recognizer in 60-03 is needed. |
| — | Our citation marker `[doc:abc1234567 p.4]` | Kept with this policy. Keep the protected-spans pass anyway (60-03 §7). |
| 11 | Stable IDs | `anonymize(text, locale, policy, existingPiiMap)` reuses IDs. The map key format is `TYPE_id` (for example `PERSON_k9x2`), and a seeded external ID (`k9x2`) comes out in the tag. HMAC IDs (parent doc) are possible. |
| — | Same person, two forms | `ZEBULON QUARTERFIELD` and `Quarterfield` got **different** IDs. 60-03 must map name forms to one canonical value (for example a `normalize()` override, or one seeded ID per form). |
| — | Tag drift | `rehydrate()` restored a tag with an extra space (`id="1" />`). Other drift forms still need the lenient matcher (60-05). |
| — | Quote-free tags | **Not possible.** `tagFormat` sets only `open`, `close` and `keyword`; `type="…" id="…"` always has double quotes. For JSON mode, restore after `JSON.parse` (60-05 §3), or post-process tags ourselves. |
| 10 | Speed, regex only | 15–24 ms for a 4-line text, including the first call. A full-page test is still open. |
| — | NER model | Types say `standard` is a "full-size multilingual model (~1.1 GB)"; `quantized` is ~280 MB. Turkish coverage is still open (item 7). |

# Part 2: in the app (branch `spike/60-rehydra`, 2026-12-12)

All text synthetic. Branch commits hold the config changes below. Lockfile note: npm 11.20 drops the 13
`tokenizers-*` platform entries on **any** install against this lockfile (checked: it happens
with no package added). The branch restores them from main, so its lockfile diff only adds
rehydra and its deps. Do the same when this lands. Tests: the 7 ingestion suites that fail on
the branch fail the same way on main; the branch adds one passing suite.

| # | Question | Result |
|---|---|---|
| 2 | Two ONNX runtimes | npm nests rehydra's `onnxruntime-node` 1.31.1 under `rehydra/node_modules`; the app keeps 1.14.0 at top level. Both loaded in one Node process on macOS. rehydra imports ONNX **lazily**, only when NER is on, so regex-only mode never loads it. |
| 3 | `next build` | Passes with `rehydra` added to `serverExternalPackages`. Standalone output traces rehydra and its nested ONNX package. A test route ran in the standalone server and masked an email. |
| 4 | Jest | Fails as-is (`Unexpected token 'export'`, ESM). Passes after adding `rehydra` to `transformIgnorePatterns` in `jest.config.js`. |
| 5 | Docker image | Built locally (arm64, not deployed) from the branch. `npm ci` passed. rehydra adds **1.5 MB** to the image. Regex-only masking ran inside the container. **NER would fail in the image:** tracing copied the nested `onnxruntime-node` 1.31.1 binding but not its `libonnxruntime.so.1` (the same problem the Dockerfile already works around for 1.14.0). If NER is turned on, add a matching copy step. |
| 6 | Model cache | `~/Library/Caches/rehydra` (macOS), `$XDG_CACHE_HOME/rehydra` or `~/.cache/rehydra` (Linux). Quantized model: 282 MB, downloaded from Hugging Face (`tjruesch/xlm-roberta-base-ner-hrl-onnx`). First download took about 7 minutes here. For Docker: bake it into the image or mount the folder; set `autoDownload: false`. |
| 7 | Turkish NER | The model card lists 10 training languages; **Turkish is not one** ([Davlan/xlm-roberta-base-ner-hrl](https://huggingface.co/Davlan/xlm-roberta-base-ner-hrl)). Even so, on 2 synthetic Turkish sentences it found all 4 persons, the company and the place. It also took a role word ("Tanık") into one person span. Too small a test to trust; the case-DB list stays the main source for names. |
| 9 | Placeholder survival per model | See below. |
| 10 | Speed and memory | Regex only: **0.7 ms p50, 1.2 ms p95** per 3.3k-character page. NER (quantized): about **400 ms** per 3k characters, warm start 0.7 s, process memory about **1 GB**. |

## Placeholder survival (item 9)

OpenRouter, 2026-12-12, total cost **$0.46**. Six models × two formats × three tasks × two
runs = 72 calls, plus 24 reruns for DeepSeek and Gemini with a higher token limit (96 calls).
About 72 replies were complete; the rest were empty or cut by the token limit. One short
passage only, so read these as a first signal, not a guarantee. The masked passage had 9 placeholders (4 persons, company, SSN, phone, address, cause
number). Tasks: a 5-sentence summary, JSON output, and a second turn that refers back to the
first.

Formats: `xml` = rehydra default `<PII type="PERSON" id="k9x2"/>`; `br` = `[PERSON k9x2]`.

| Model | Broken or invented placeholders | JSON valid | Note |
|---|---|---|---|
| `anthropic/claude-opus-5.5` | 0 | 4/4 | |
| `anthropic/claude-sonnet-5.5` | 0 | 4/4 | |
| `openai/gpt-5.6-luna` | 0 | 4/4 | |
| `x-ai/grok-4.7` | 0 | 4/4 | |
| `deepseek/deepseek-v4.1-flash` | 0 | 4/4 at `max_tokens` 6000 | At 900 it returned empty text: thinking used the budget |
| `google/gemini-3.8-flash` | 0 | `br` 2/2, **`xml` 1/2** | At 900 tokens replies stopped mid-tag. The broken JSON had `"name": "<PII type="PERSON" id="k9x2"/>"` with unescaped quotes |

What this means:

- No model changed, merged or invented a placeholder in this test. The lenient matcher in
  60-05 stays as a safety net. Re-run this test with real-length passages in 60-08.
- **Use the bracket form `[PERSON k9x2]` everywhere** (chat, JSON, MCP). The XML form broke
  JSON once; the bracket form did not in this test. rehydra's `tagFormat` cannot drop the quotes, so we
  rewrite tags to brackets after `anonymize()` and back before `rehydrate()` (60-05).
- Replies can stop mid-placeholder when a thinking model runs out of tokens. The stream
  restorer must hold back a partial `[PERSON k9` at the end of a stream and flag it.
- Masked calls need a higher `max_tokens` for thinking models; 900 is too low.
- Models kept the meaning: they named "the petitioner [PERSON k9x2]" correctly. One reply
  called a person "the phone number associated with" someone. That is a model error, not a
  masking one.

## Recommendation after part 2 (operator to decide)

- Recommended: v1 is **regex + our recognizers + the case-DB name list, without NER**.
  Trade-off: any name that is not in the case DB and not caught by a pattern goes out
  unmasked (chat, MCP results, cloud embeddings). It is fast
  (about 1 ms per page), needs no model download and no ONNX, and adds little memory.
- NER is an optional second pass, off by default. Decide after the observe week in 60-09
  shows how many names the list misses. If it goes on, test the Docker items in row 5 first.
- Placeholder form: `[TYPE id]` (this one follows from the test).

## Still open

- The NER decision (operator).
- If NER is turned on: the Docker copy step for `libonnxruntime.so.1` (row 5), and an x64 build.
- The standalone server logged `Embedding/parsing worker failed to start … [object Object]`
  with a throwaway DB. Not checked against main; likely the empty DB.
