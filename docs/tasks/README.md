# Retrieval & RLM — Engineering Task Proposals

**Status:** Proposed · **Last updated:** 2026-06-08

These are concrete, code-grounded engineering proposals derived from the verdict and the
"ideas to evaluate later" list in [`../rag-hybrid-retrieval-and-rlm-analysis.md`](../rag-hybrid-retrieval-and-rlm-analysis.md).
That document is an *analysis* (nothing changes because of it); these files translate its §8
forward-looking ideas into actionable tasks that cite real files and symbols in this repo.

Each task is a single self-contained markdown file with: Problem/opportunity · What we already have
(file:line) · Proposed approach · Implementation steps · Risks/open questions · How to measure
success · References. Nothing here is implemented — these are proposals for review.

| # | Title | Effort | Priority | One-line summary |
|---|-------|--------|----------|------------------|
| [01](./01-adaptive-rag-router.md) | Adaptive-RAG complexity router | M | High | Auto-pick no-retrieval / single-shot hybrid / deep-search / RLM per query, so simple lookups skip RLM's cost+latency (today `useRlm`/`deepSearchMode` are manual UI toggles). |
| [02](./02-graph-aware-retrieval-haystack.md) | Graph-aware retrieval over the existing Haystack/Xeto graph | M | High | Reuse our authoritative legal knowledge graph + `prisma-traverse` for multi-hop *retrieval/expansion* (connections between parties/motions/filings), not just `case_id` filtering. NOT Microsoft GraphRAG — no entity extraction. |
| [03](./03-colpali-visual-retrieval.md) | ColPali/ColQwen3 layout-aware visual retrieval | L | Medium | Late-interaction (multi-vector MaxSim) retrieval over exhibit/scanned page-images, where text-only chunking loses stamps/tables/signatures. Feeds the existing `rerank()` stage. |
| [04](./04-learned-fusion-weighting.md) | Learned / query-dependent fusion weighting | M | Medium | Replace the fixed RRF `k=60` and the arbitrary `SOFT_BOOST = 1.2` with tunable / query-dependent / learned weighting. Closes the one real gap vs. the blog's ideal. |
| [05](./05-reranker-resilience-and-chunk-overlap.md) | Reranker resilience + chunk-overlap tuning | S | Medium | Two small, well-scoped hardening items: a graceful first-stage-order path for the 90s reranker timeout on a degraded fleet, and revisiting the 50-token chunk overlap for legal boilerplate. |
| [06](./06-mcp-two-profiles.md) | MCP two profiles: `local` evidence engine + `routed` LLM router | L | High | Split the MCP surface into a fail-closed local-only evidence engine and a preset-driven cloud router, with async research/report jobs, PresetV2, provenance logging, and a profile-aware bridge. **Implemented 2026-09-03.** |
| [14](./14-alternation-recall-and-speaker-attribution.md) | `scan_for_pattern` alternation recall, honest exhaustion, speaker attribution | M | High | An alternation of transcript boilerplate returns zero (short branches dropped → lone stopword survivor → `\|` barred from full-scan rescue); a cursor-free final page can still carry a cap warning, so no negative finding is defensible; and speaker attribution is retrievable from chunk text despite a null `speakers` column. |
| [15](./15-branch-coverage-generalisation.md) | Generalise branch coverage beyond alternations | S | Critical | Task 14 applied its own rule only where a `\|` was present, so `[Cc]ould not do` (keywords reduce to the stopword `not`) still returns a cursor-free zero while the same phrase de-tokenised finds a real hit. Also corrects task 14's overstated completeness guarantee: escalation was gated on a *capped* pool, and an empty pool is never capped. |
| [22](./22-rerank-observability.md) | Rerank is unobservable, unverifiable, and skipped for RLM evidence | S+M | P0 | The cross-encoder *does* run, but `rerankScore` equals `score` by construction (the first-stage score is overwritten in place, then boosted), the flag gating it is a pool size read *before* the call, there is no `rerank` phase, and RLM-round evidence bypasses rerank entirely. |
| [23](./23-corpus-status-and-denominators.md) | `corpus_status()` and naming the denominator | S | P0 | **Implemented 2026-09-08 (items 1–4, 7).** Measured: 864 documents, 96 indexed (11.1%), 768 never ingested; per-case coverage 2.3%–44.4%. Items 5–6 (the denominator in scan prose) are done too; see 33. **Amended 2026-12-24:** page figures move to 96. |
| [24](./24-completeness-object.md) | Machine-readable `completeness`, instead of warning prose | S+M | P0 | Callers regex-match English to decide exhaustiveness. `scan_for_pattern` already computes every fact (5 vars need hoisting); `query_case_knowledge` computes none. `exhaustiveOverIndex` + `corpusCoverage` — two claims, two fields, no threshold. **Amended 2026-12-24:** page figures, filters, and when it must be `false`. |
| [25](./25-rlm-notes-live-trace.md) | `rlmNotes` is empty during the run, not on the result | XS+S | P1 | v12 had it backwards: the result carries the notes; `research_status` is empty for the whole run because they are replayed after the await. Report jobs never call `rlmNote` at all. |
| [26](./26-batched-chunk-context.md) | Batched `get_chunk_context({ chunkIds })` | M | P1 | 4–6 store probes per call, not 3; no liftable function exists, so batching needs an extraction refactor first. Build the batched form first, single-target as a thin caller. |
| [27](./27-subquery-grounding-gate.md) | Ground sub-queries before deep retrieval | S | P1 | ~50 s of a 140 s job spent retrieving invented subjects. A gate at `gather-evidence.ts:427` reuses fuse+rerank signals already paid for — no extra retrieval. |
| [28](./28-server-side-speaker-attribution.md) | Server-side `speaker` + `speakerBasis` | M | P1 | Turns task 14's five-call caller-side ritual into a field. `speakerBasis` distinguishes a text-derived guess from a structurally-backfilled fact. |
| [29](./29-progress-notifications.md) | Progress notifications — extend the bridge that exists | S–M | P2 | v12's premise was wrong: `notifications/progress` is already implemented in `scripts/mcp-bridge/bridge.mjs` with `seq` resumption. What is missing is the cursor on events and three silent mutations. |
| [30](./30-mcp-parity-and-fleet-visibility.md) | Parameter parity + read-only fleet tools | S | **P1** | `searchMode`/`recordStatus` exist only on `query_case_knowledge`; `multiPass` is a *synthesis* switch. **Part 3 amended 2026-09-09:** the fleet tool must probe not relay (vLLM has no `/api/ps`), the role→port map exists three times and disagrees, and there is no declared status type at all. Blocked by 39. |
| [31](./31-result-size-economy.md) | `fields` projection and count-only summary | S | P1 | **Amended 2026-12-24:** field sizes added, item 1 dropped, one selector. The 60 KB cap is a **client** display limit, not a server ceiling — the docs say otherwise and should be corrected first. Pagination cost is the real justification. |
| [39](./39-role-aware-readiness.md) | Role-aware readiness — populate the mechanism that exists, retire the global | S–M | P1 | Readiness is ONE cached boolean from a completion-only probe, applied to all six roles: `notReady` read `[]` while the retrieval path hung. A per-tool dependency mechanism already exists and ~9 tools use it — the defect is the `ollamaUp` global layered on top. Declare roles, delete the second gate. Unblocks 30 and 38. |
| [40](./40-fleet-admission-control.md) | Fleet routing spreads load but never refuses it | M | P1 | Load spreading is real and GPU-aware. But `activeRequests` occurs at three lines — the type, the selection read, and a log field — and is **never compared to a limit**: no admission control, no queue, so a saturated fleet makes the fifth caller wait rather than told. Release is fire-and-forget, so the counter can leak and bias routing away from a free host. Concurrency multiplies task 38's budget gap. |
| [34](./34-ingestion-dry-run-and-retry.md) | Ingestion dry-run, and a retry that is actually bounded | S–M | P0 | Blocks 35. `ssPromoteDiscovered` **does not exist** — it is prose cited as real in two documents. No attempt counter exists anywhere: filed failures loop unboundedly across restarts, unfiled ones are terminal. The OCR branch pauses the whole process for 30 s per requeue. |
| [35](./35-bulk-promotion.md) | Bulk promotion of the 768 un-ingested documents | M | P0 | The only task that changes what the system can answer. `filingId` is not required to parse, so this is a status update, not 768 filing decisions. Waves by case, smallest first — compute the order from `corpus_status` at run time and re-read between waves; it reordered within hours of being written down. Needs 21 **and** 34. **Amended 2026-12-24:** briefs and supplemental records first, through the parse route. |
| [36](./36-reparse-pre-structure-documents.md) | Re-parse the 74 documents predating structured parsing | M | P1 | 74 of 96 indexed documents have no `parserVersion`; only 22 (2.5% of the corpus) have structure. "Run the backfill" was the wrong frame — three quarters of the indexed slice has nothing to back-fill *from*. |
| [37](./37-generated-prose-denominators.md) | Denominators in generated prose | M | P1 | `gaps` and report prose are LLM-authored at runtime, so no string sweep can see them — and they are the sentences most likely to be pasted into a filing. Needs 24. Inject the denominator **and** validate the output; context is a suggestion, the check is the guarantee. |
| [38](./38-interactive-embedding-budget.md) | The interactive embedding path has no interactive budget | S–M | P1 | Rerank has an interactive timeout that degrades to first-stage order with a user-facing warning; embedding has one constant for every caller, 3 attempts and exponential backoff — a computed worst case of ~370 s against rerank's 30 s. Diagnosed, not proven: nothing observed reached any timeout. Instrument (item 6) before tuning. Amends 30 with probe-don't-relay, the role→port map, and UNREPORTED ≠ down. |
| [33](./33-full-scan-denominator-gap.md) | The denominator attached to the weaker proof, not the stronger one | XS | P0 | **Implemented 2026-09-08.** Task 23 items 5–6 shipped the denominator on the uncapped `fts+regex` proof, but all three `full-scan` paths — the ones that read every chunk and sound strongest — carried no numbers. The more confident statement was the less qualified one. |
| [32](./32-draft-semantics-reconciliation.md) | Two meanings of "draft" in one payload | XS–S | P2 | `Draft: Motion` beside `containsDraft: false`. Trace both derivations before renaming — a clearer name on a wrong value is worse than a confusing name on a right one. **Amended 2026-12-24:** scan rows have no draft mark. |
| [50](./50-rlm-sandbox-unassignable.md) | `ss-rlm-sandbox` cannot be assigned on any host | S–M | P1 | **Implemented 2026-09-15.** The master always pushes a runtime, so `resolveMode` short-circuits to `resolveModeForRuntime`, which has no `ss-rlm-sandbox` case in any of its four branches → the mode is silently skipped on Mac, Windows **and** Linux. Adds a fifth `docker-cpu` (no-GPU) runtime, wires port 8101 into the roleassign UI, normalizes stale rows, and fixes `RUNTIME_VALUES` dropping stored `docker-model-runner` rows. |
| [61](./61-pdf-engine.md) | One PDF engine that cannot fail silently | M | P0 | A 2026-12-14 re-index exposed four silent faults in the server image (unbounded `rayon` pool, no `pdftoppm`, missing `pdf.worker.mjs`, main `pdfjs` build on Node 22). Fixed; adds a build-time PDF smoke test and a `@hyzyla/pdfium` spike to replace `pdfjs`/`pdfdown`. |
| [70](./70-tag-panel-saves-only-changes.md) | The tag panel must save only what the user changed | S | P0 | Each save stores the worked-out side as a manual choice, so a corrected "Filed by" keeps the old side. |
| [71](./71-filed-by-slot-and-ref-names.md) | One "Filed by" slot on every filing type | S | P0 | Motion lacks `authoredBy`. Ten tag names are missing from the ref list, so the panel shows raw ids. |
| [72](./72-one-filed-date.md) | One filed date, and no proposal for a date that is already right | S–M | P0 | `Filing.filingDate` and the `filedOn` tag can differ, and tag-fill can propose the old date as "high". Must ship before 73. |
| [73](./73-add-form-filed-by-and-filed-on.md) | "Filed by" and "Filed on" in the Add New Filing dialog | M | P0 | Adds the fields and the persona picker, keeps typed values, and makes a retry reuse the filing. |
| [74](./74-per-file-fill-button.md) | The small "Fill Haystack Tags" button on a file row saves nothing | XS | P1 | It leaves out the proposed values, so the server refuses each entry. Open the review panel instead. Read in code, not run. |
| [75](./75-refuse-a-stale-apply.md) | Tag-fill must not overwrite a value that changed after the scan | S | P0 | Adds a check to apply and undo, and a result for each entry. |
| [76](./76-tag-status-for-the-case.md) | Show a status for every tag in the case | M | P0 | Extends the dry-run with a status and reason per tag, and a mode with no model and no writes. |
| [77](./77-file-stamp-from-page-text.md) | Read the file stamp on the pages where it is | M | P1 | The date rule sees about 6,000 characters, not the full document. Page-text counts are not verified. |
| [78](./78-tag-fill-proposes-filed-by.md) | Tag-fill proposes "Filed by", and the user picks the persona | M | P1 | Covers old filings and those added without a form. Never links a person without a click. |
| [79](./79-persona-merge-and-delete-keep-tags.md) | Persona merge and delete must follow the tags | M | P1 | Merge updates 4 of 13 person columns and no tags. Delete checks roles only. |
| [80](./80-search-filed-by-and-filed-on.md) | Search must find "filed by" and "filed on" | M | P2 | The filter matches one of two stored shapes, and `filedOn` points to a field with no search rule. |
| [81](./81-picker-case-people-and-create.md) | Persona picker: people of this case first, and "Create new" | S–M | P2 | Groups the list and checks for doubles before a create. |
| [82](./82-keep-tags-when-type-changes.md) | Changing a filing's type must keep its tags | S–M | P2 | Tags live in a different table per type, and nothing moves them. Read in code, not run. |
| [83](./83-search-the-current-table.md) | Search the current table; no "proven" from a short scan | S | P0 | A held table misses new rows, and the scan still says "proven". Seen once on the served store (44,041 of 46,555); that gap is now closed. |
| [84](./84-keyword-index-coverage.md) | The keyword index covers no rows | S | P0 | 0 of 46,555 rows on the server, 0 of 40,837 in a local copy. Keyword search loses matches with no warning. Has an operator step that needs approval. |
| [85](./85-scan-matches-added-text.md) | The scan matches text the indexer added | S | P0 | A phrase from a machine-written summary can be reported as on the page. Adds `matchIn`. |
| [86](./86-false-proven-absence.md) | "Proven absent" for text that is in the index | S | P0 | Two cases that tasks 14 and 15 miss. |
| [87](./87-cursor-fingerprint.md) | A cursor must belong to one query | XS | P1 | A long pattern or a changed filter lets the wrong cursor through, and rows are skipped. |
| [88](./88-where-clause-safety.md) | A filter clause must not leave its case | S | P1 | One `OR` in `whereClauses` cancels the case filter and the draft filter. |
| [89](./89-page-filter-and-its-denominator.md) | Page filter with an honest zero | S–M | P0 | `documentId` and `pages`. Zero chunks means "nothing was searched". |
| [90](./90-shared-quote-and-page-text.md) | Shared quote matching and page text | M | P1 | Joins chunks and pages, so a quote over a break can match. |
| [91](./91-verify-citation.md) | `verify_citation` | M | P1 | Checks a list of quotations against document and page. Five verdicts. No LLM. |
| [92](./92-status-for-each-phrase.md) | Many phrases, one answer for each | M | P1 | `patterns[]`: found, absent, or not reached. |
| [93](./93-chunker-drops-page-text.md) | The chunker drops headings and figure text | M | P1 | Pages look indexed and still miss text. Do it before the next wave of 35. |
| [94](./94-repeated-exhibit-images.md) | Index an exhibit image on every page that shows it | S | P1 | Only the first copy gets exhibit text today. |
| [95](./95-keep-ocr-text.md) | Keep good OCR text | S | P1 | A thin text layer can replace it. |
| [96](./96-page-coverage.md) | Say how many pages have no searchable text | M | P0 | INDEXED means at least one vector. Adds page figures. |
| [97](./97-ocr-outcome-per-page.md) | Record what OCR did on each page | M | P2 | Empty, short and rejected OCR looks like success today. |
| [98](./98-transcript-lines.md) | Page and line for a transcript hit | M | P2 | Item 1 is P1: it stops a page number from being cited as a line. |
| [99](./99-ocr-tolerant-matching.md) | Opt-in match for OCR spacing and hyphens | M | P2 | Labelled, and never a proof of an exact quotation. |
| [100](./100-search-route-guards.md) | Access check on every search route | XS–S | P1 | Only deep search has it. Read in code; no live request sent. |
| [101](./101-lock-rr-and-cr-citations.md) | Lock RR and CR citations with tests | S | P0 | **First.** No test covers the formatter. The scan drops "Supp."; a page number can be cited as a line. |
| [102](./102-rlm-sandbox-cannot-search.md) | The RLM sandbox cannot search | M | P1 | For later. It answers, but it ignores the tools, so it always adds 0 sources. |

> **Table is stale from 41 onward.** Tasks 41–49 exist as files but were never
> added here; 50 is listed because it was written against this convention. Treat
> `ls docs/tasks/` as the authoritative index until the table is reconciled.

## Status of tasks 70–102 (2026-12-24)

Each task file holds the details and the proof. "Partly" means that the open part needs the user, a person's eye, a
live server or a database change.

| State | Tasks |
|---|---|
| Done | 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 81, 82, 84, 85, 87, 88, 89, 90, 92, 94, 99, 101 |
| Partly | 24, 31, 52, 80, 83, 86, 91, 93, 95, 96, 97, 98, 100 |
| Not started | 102 (for later), and the re-index in 35 and 36 |

**A page repair of a Reporter's Record keeps the line numbers** from the version after 2026-12-24 on (task 52). Do not run
one on an older version.

## Tasks 70–82 — provenance and build order (2026-12-24)

These tasks come from a user request about tags on the case page. The design is in
[`../PLAN-case-tags-and-persona-picker.md`](../PLAN-case-tags-and-persona-picker.md). "Filed by" is a
persona, stored as `authoredBy` (decided 2026-12-24).

Order: 70, 71, 72, then **73** (the Add form), 74, 75, **76** (a status for every tag), then 77 to 82.
Task 72 must ship before 73.

## Tasks 83–101 — provenance and build order (2026-12-24)

These come from a field report on a citation check (2026-12-19) and a check of that report against the code. Both
are in [`../MCP-Improvements/REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md).

> **Rule (user, 2026-12-24): we cannot break RR and CR citations.** Task 101 goes first. No other task ships if it
> changes a correct record citation.

One reader checked each finding, and a second reader repeated the check. A review then opened the cited lines and ran
many of the "fails today" rows on synthetic data. Counts marked "local copy" do not measure the served store.

### Where each point of the field report went

| Recommendation | Task |
|---|---|
| 1. `verify_citation` | 91, on top of 90 |
| 2. Page filter | 89. No `pageRange`: `pages` covers it |
| 3. Compact output | 31. `fields` and `snippetChars`. No `compact: true` beside them |
| 4. Page coverage | 96, with 24 and 97 |
| 5. Grouping by phrase | 92. A list of phrases; the tool does not split a regex |
| 6. Transcript lines | 98. `transcriptPage` waits for its item 5 |
| 7. OCR-tolerant matching | 99 |
| 8. Index the rest | 35. Needs the user's approval |

| Problem | Task |
|---|---|
| 1. Low coverage | 35, 24 |
| 2. Gaps inside indexed documents | 93, 94, 95, 96, 97 |
| 3. Large responses | 31 |
| 4. No page filter | 89, 88 |
| 5. One phrase fills the page | 92 |
| 6. No page and line | 98 |
| 7. No batch check | 91 |

| Open question | Answer |
|---|---|
| Why did the third copy return nothing? | Not settled. See the next table |
| Why did the short phrase return nothing? | Not settled. See the next table |
| Can `whereClauses` filter by page today? | Yes. The syntax is in 89 |

### The two misses — candidate causes

The report is redacted, so neither miss could be repeated. **No cause is proven.** The order is by how well each cause
fits and how cheap its check is. Keep all output outside the repo.

| # | Candidate | Fits | Check that tells it apart |
|---|---|---|---|
| 1 | The row was returned, but `match` named another phrase or the added line (92, 85) | Both | Search the full `text` of the saved rows for the phrase. A hit on that page settles it |
| 2 | The scan did not reach the row: old table copy, keyword scan, or a page cut by `limit` (83, 84, 92) | Short phrase; third copy only for the old table | Search the phrase alone, scoped to the case. Compare `scanned` with the count |
| 3 | The image was skipped as a repeat (94) | Third copy, in part | List the chunks of the three pages. The third has no exhibit row, and the others do |
| 4 | The page's text was lost or never stored: heading or figure dropped, OCR text replaced, short or rejected OCR (93, 95, 97) | Both | Compare the page cache with the page's chunks. In the cache but not in a chunk: 93 or 95. In neither: 97 |
| 5 | The phrase crosses two chunks or two pages (90) | Both | Join the chunks of the page, then search |
| 6 | The OCR text differs: a space, a hyphen, a label or a wrong letter (99) | Both | Read the chunk text beside the page image |

**Build order:**

0. **Before anything else: 101**, with item 1 of 98.
1. Answers that are wrong today: 83, 84, 85, 86, 87.
2. One page, one document: 88, then 89. Task 100 can go at any time.
3. The citation check: 90, 91, 92, and 31.
4. Honest coverage: 96, with 24.
5. Lost text: 93, 94, 95, and the repair fault in 52. Then the next wave of 35.
6. Later: 97, 98, 99.

## Tasks 22–32 — provenance

Tasks 22–32 derive from [`../MCP-Improvements/REPORT-v12-mcp-surface-for-fast-correct-answers.md`](../MCP-Improvements/REPORT-v12-mcp-surface-for-fast-correct-answers.md),
which was written from the caller's side without reading the source. Four of its premises were then
found wrong (`rlmNotes` inverted, `notifications/progress` already implemented, the 60 KB cap on the
client side, `rerankPoolSize` never reaching a response). **Task 23 was built and verified end to end;
22, 24 and 25 are written against source read during the same session; 26–32 are marked
*diagnosed, not verified* in their own headers** — treat their designs as proposals whose premises
still need reproducing, not as settled specifications.

## On "are we already doing GraphRAG?"

The answer is **no, not in the Microsoft-GraphRAG sense** — but we already have most of the
substrate. See [task 02](./02-graph-aware-retrieval-haystack.md) for the full framing. Short version:
our `src/lib/haystack/` is **Project Haystack / Xeto** (a typed tagging ontology), and the graph it
backs is *authoritative* (built from parsed filings at ingestion, not LLM-extracted). Today that
graph is used at query time only to compute **filters** (`case_id IN (...)`), not for multi-hop
retrieval or community summarization.
