# Task 60-01 — Spike: can `rehydra` run inside Sound Suite?

**Parent:** [60-pii-masking.md](60-pii-masking.md) · **Status:** planned · **Size:** S–M

The goal is to answer the "not verified" rows of the parent doc with evidence, on a branch,
before any production code. Throw the spike code away afterwards; keep only the findings.

## Questions and how to answer each

| # | Question | How | Pass |
|---|---|---|---|
| 1 | Does `npm i rehydra@0.17.0` install next to our deps? | install on a branch; `npm ls onnxruntime-node better-sqlite3` | installs; note every peer warning |
| 2 | Two native ONNX runtimes (ours 1.14 via `@xenova/transformers`, theirs ^1.17) in one process? | a Node script that loads `@xenova/transformers` and runs rehydra NER in the same process | both run; no crash, no symbol clash |
| 3 | Works under `next build` and the dev server? | add to `serverExternalPackages`; call it from a test API route | build passes; route returns masked text |
| 4 | Works under Jest? | a `@jest-environment node` test; if ESM fails, try `transformIgnorePatterns` or a thin wrapper loaded with dynamic `import()` | test runs, or a documented mock pattern like the one in `embedding-stamp.test.ts` |
| 5 | Works in the Linux Docker image (basws42)? | build the image locally with the spike; run the script in the container | runs; note image size change |
| 6 | Where does the NER model download from and cache? Offline? | `onStatus` logs; `listDownloadedModels()`; then `autoDownload: false` with no network | path known; plan to bake or mount it (`/data/v1/models/rehydra`) |
| 7 | Does the NER model handle Turkish? | read the model card; run 20 synthetic Turkish sentences with names and addresses | recall per type written down |
| 8 | Can a custom recognizer emit `PERSON` and `ORG`? | `RegexRecognizer` subclass with `PIIType.PERSON` | tag type comes out as PERSON |
| 9 | Which tag format do our models keep intact? | send 50 synthetic prompts with tags to each model we use (Claude Sonnet/Opus, the OpenRouter chat models in `src/lib/openrouter/models.ts`, local Ollama completion model); ask for a summary and a JSON answer | per model: % of tags returned byte-exact, % restorable by the lenient matcher. Compare default `<PII …/>` with `[[TYPE:id]]` |
| 10 | Latency | mask a synthetic 73-page document (regex only, then with NER quantized) | ms per page; decide if NER can run on every request |
| 11 | Stable IDs through `existingPiiMap` | seed HMAC ids, mask twice, compare | same ids both times |

## Output

- `docs/tasks/60-01-findings.md` with one row per question: result, numbers, decision.
- Update the "verified" table in the parent doc.
- A go / no-go: full rehydra, rehydra without NER, or a different approach.

## Rules

- Synthetic text only. Do not run the spike on a real case corpus.
- Do not merge the spike branch.
- Spend for item 9 stays under the OpenRouter sandbox limit; record the cost.
