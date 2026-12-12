# Task 60-01 — Spike findings (part 1: library alone)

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

## Still open

Items 2 (two ONNX runtimes in one process), 3 (Next build), 4 (Jest), 5 (Docker image),
6 (model cache path, offline), 7 (Turkish NER quality), 9 (tag survival per model, needs
OpenRouter spend), 10 with NER on.

## Decision so far

Go for regex-plus-custom recognizers. The case-database list gives names without NER. Decide
on NER after items 2 and 7.
