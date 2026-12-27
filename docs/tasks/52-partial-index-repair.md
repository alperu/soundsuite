# Partial-index repair: the list, tested one by one

**Status:** 13 defects fixed · 24 of 25 original documents cleared · 2 open · the two faults of 2026-12-24 are
fixed and deployed · cut OCR answers: fixed and deployed · 103 older pages repaired, and the last 10 of them on
2026-12-25 · about 40 pages with a bad text layer are not repaired
**Dates:** 2026-09-15 (survey and repair) · 2026-09-16 (OCR truth-telling)

Documents are identified by the first 8 characters of their UUID and a page
count only — no titles, cause numbers or party names (see CLAUDE.md).

---

## Why "repair does not work"

The complaint was a 33-page motion with one missing page that would not
repair. It turned out to be four independent defects stacked on one page.

| # | Defect | Fix |
|---|---|---|
| 1 | Repair chose its embedding provider from a **stale hand-copy** of worker-init's switch. On an OpenRouter-only install every repair died on a local Ollama model the host never had. | `ac67a077` |
| 2 | The failure was classified `reindex-request-failed` and **burned all 3 attempts**, so fixing the routing did not revive the page — it stayed permanently "given up". | `b0e65640` |
| 3 | `partial-status` filtered `status: 'INDEXED'`, so a document **mid-repair vanished from the list** that would flag it. A stuck repair looked like a fixed document. | `48dc8f7e` |
| 4 | Repair **reported success having written nothing**, after deleting the pages' existing vectors. | `ac67a077` |

After the fixes, that page repaired in **2.4 seconds**.

---

## The list, and what each one did

Original survey: **25 documents, 390 missing pages**, verified by counting
rows in LanceDB (not by asking the repair endpoint).

### Cleared — 18 documents

| doc | pages | missing | result |
|---|---|---|---|
| `375c8a06` | 146 | 9 | fixed — all 9 had been terminal with `unknown` |
| `56443035` | 105 | 18 | fixed, incl. a density-0 page, 131s |
| `d527cd91` | 49 | 3 | fixed |
| `3ed5e41d` | 101 | 3 | fixed |
| `87795df2` | 1403 | 2 | fixed, 175s |
| `10750cc2` | 39 | 2 | fixed, 91s |
| `54bd38d2` | 51 | 2 | fixed |
| `d74939ee` | 82 | 2 | fixed |
| `8a447e60` | 39 | 2 | fixed |
| `68643a84` | 43 | 2 | fixed |
| `77fcdd16` | 106 | 2 | fixed |
| `36fd1aec` | 32 | 1 | fixed — 46s, the time is an OCR pass |
| `da4894e7` | 52 | 1 | fixed |
| `5860af0b` | 13 | 1 | fixed |
| `f7a14e18` | 52 | 1 | fixed |
| `a1717d27` | 46 | 1 | fixed |
| `d51c9fad` | 230 | 1 | fixed |
| `1f289e4e` | 15 | 1 | fixed |
| `b1fd4915` | 33 | 1 | fixed — the reported document |

`1067fb90` (665p) went 41 → 2 and `f9046761` (154p) 28 → 4.

### Still open — 6 documents, 308 pages

Marked `INDEXED` with **zero vectors anywhere**. Not a partial-index gap:
nothing was ever written, and per-page repair cannot fix it.

`457d12a8` 198p · `c2256da8` 49p · `f6731412` 31p · `83738a6d` 20p ·
`032289d1` 8p · `a8a47761` 2p

Discriminator run: 30,961 LanceDB rows, 90 distinct `document_id`, 92
`Document` rows. Orphaned ids: 5, all `filing-index-*` synthetics with one
row each. **No id-remap**, no page-count match to any of the six. The files
are all still on disk.

Cause: `ingestion-pipeline.ts` stamped `INDEXED` without checking that any
vectors were written. `verifyIndexing` runs immediately above that write but
is explicitly non-fatal, so its finding never reached the decision. Now
guarded (`29514e21`): 0 chunks with `pageCount > 0` → `ERROR`, with a message
saying it needs re-ingestion.

**These six need re-ingesting.** Not done — 308 pages of OCR/embedding, and
it needs a quiet queue.

### Genuinely unfixable — 4 pages

`f9046761` pages 141, 142, 143, 145: `ocr-empty`. OCR ran through every
extraction path and found no text. This is the correct terminal class.

---

## Defects found by testing rather than by reading

**Density 0 does not mean "no text."** Two pages reported
`textDensity: 0, source: 'extract', textPreview: ''`. Repairing them anyway
took 5s and they came back indexed at density **938 and 524 via plain
extraction** — no OCR. `page-report` reads density from `PageCache`, wiped
after ingestion, then falls back to a `PageScore` snapshot that can predate
the page. A heuristic built on that signal would have abandoned 69
recoverable pages. Corrected in `85a94350`; the runner now attempts the page
and lets the attempt decide.

**A big repair orphaned itself.** 41 OCR pages in one request ran ~370s and
died with a bare `TypeError: fetch failed`. The request was orphaned, not
cancelled — the server was still OCRing page 244 **thirteen minutes** after
the client gave up, holding the document in `FIXING_PARTIAL` with its repair
lock while nothing watched. A later attempt was refused with "A repair is
already running for this document." That is the reported "it says fixing but
nothing is happening". Requests are now chunked to 8 pages (~75s) in both the
runner (`29514e21`) and the panel (`f2446231`).

**A hung embed never threw.** `embeddingProvider.embed()` was a bare `await`.
The error path correctly restores the previous status, but it can only run if
something throws, so a hung host left the document in `FIXING_PARTIAL`
forever. Per-batch deadline added (`ac67a077`).

---

## What was built

- **`partial-repair-runner.ts`** — loops (the route deliberately does not) and
  verifies each document against `page-report` row counts rather than the
  repair endpoint's own claim. Pages the endpoint claims but the index denies
  are reported as `unverified`. Zero-vector documents are classified
  `needs-reingest` and skipped, so a 198-page document does not become 198
  futile one-page repairs.
- **`Repair All Partials` button** — immediately left of the stop button, plus
  the always-visible toolbar (the stop button only exists while documents are
  selected). SSE-streamed; the button becomes its own stop control and the run
  stops at a document boundary, never mid-document — `reindex-pages` deletes a
  page's old vectors before inserting new ones.
- **23 tests** across `partial-repair-runner` (12) and `repair-tracking` (6
  new), plus one route assertion corrected because it encoded defect 2.

Test suites in the touched areas are at baseline parity: 7 pre-existing
failures before this work, 7 after.

---

## Part two — what a page's failure actually means (2026-09-16)

The survey above cleared the repairable pages. What remained forced a
correction: the pipeline could not distinguish a page with no text from a page
whose OCR had been thrown away, and it blamed the page for both.

### The conflation

`OCRResult.text === ''` meant two different things:

- the page genuinely has no text, and
- OCR read the page fine and the quality gate discarded its output.

Acting on that, four pages of a tax schedule were labelled "image-only, no
extractable text". The model had in fact returned 11,766–32,467 characters of
correct form data before degenerating into a repetition loop. Two of those
pages later extracted at density 1132 and 1362.

`OCRResult` now carries `rejected`, `rejectionReasons` and
`rejectedTextLength` — the last being the evidence the page HAS text.

### Three page states, not one

| state | meaning | terminal? |
|---|---|---|
| `blank by design` | ink below threshold, OCR empty — no text exists | yes, and not a gap |
| `image-only` | ink present, OCR genuinely returned nothing — a photograph | yes, a fact about the page |
| `ocr-quality-rejected` | OCR read it, the gate discarded the output | **no** — keeps its retry budget |

The operator's page-by-page read is what proved all three are real: of four
pages in one volume, one "has only image" and another "has some document but
it is hard to parse". The classifier now agrees, and the second page indexed on
retry at density 654 — it would have stayed unindexed forever under the
previous terminal `image-only` label.

`image-only` is persisted as a PageCache source so detection can see it, which
required fixing three consumers that each treated an unknown source as a
defect: `indexing-verifier` counted it as a gap, `readiness/collect` scored it
`missing`, and `readiness-backfill` would have **erased every mark** on its
next run.

A document whose only gaps are unindexable now reads **"Indexed (Nothing to
repair)"** in a lighter green and keeps its Fix Partial button — the panel is
how an operator sees which pages hold no text and why.

### Salvaging the discarded text

856 of 1,578 gate rejections were pure `repetition-loop`. The gate is right
that garbage must not reach the index, but discarding everything lost pages
that were largely correct, so the good prefix is now kept when repetition is
the *only* defect. A combined verdict salvages nothing: an output that is also
CJK soup was never trustworthy.

Getting the objective right took three attempts, each corrected by evidence
rather than reasoning:

1. **Longest prefix that passes the gate** — maximises length, so it kept
   repetition up to the detector's tolerance: 2,571 characters returned for
   663 characters of real text.
2. **Last line that said something new** — dragged to the end of the output by
   a single late novel line.
3. **Local dead run of 24-char windows** — what finally worked, because two
   real captures showed the loops are *intra-line*: one had 18 lines averaging
   1,442 characters each, which every line-granularity measure calls healthy.

Verified on those captures: 25,954 → 5,540 chars kept (21%), and 32,467 →
1,893 (6%), where both had previously been discarded whole. Each result is
re-checked against the full gate, is a true prefix, and ends on whitespace.

Capture is gated on `data/ocr-captures/` existing (a directory, not an env
var, so it can be switched on mid-run). **A capture is verbatim OCR of a real
litigation page and must never be committed**; `/data` is gitignored and the
replay test takes its path from `OCR_REJECT_FIXTURE`, skips when unset, and
asserts only on shape.

### Reliability defects found by using the thing

- **A hung embed never threw.** `embed()` was a bare `await`; the error path
  restores status but only runs if something throws.
- **A big repair orphaned itself.** 41 OCR pages in one request ran ~370s and
  died with `TypeError: fetch failed` while the server kept working headless
  for 13 more minutes, holding the repair lock.
- **An SSE stream with no heartbeat** was killed at exactly 300s by undici's
  body timeout. A keepalive comment every 15s fixed it (survived 5m43s).
- **A lock with no owner.** `FIXING_PARTIAL` is the lock; nothing released it
  when the holder vanished, and every later repair was refused 409 forever.
  Now reclaimed after 10 minutes of no progress, failing closed on an
  unparseable timestamp.
- **Blank classification is skipped above 25 gaps** — silently, on exactly the
  documents that need it most. Now logged.

---

## Open

1. **`4740bf99`** — 160 pages under repair as of 2026-09-16 13:09; 72 done in
   the first 9 rounds with zero failures, ~23s/page.
2. **Stop repairing is not dependable** (task #18). It relies on
   `request.signal.aborted`, which fired on a clean socket close and not when
   the client process was killed — the run then continued headless. Needs an
   explicit server-side cancel flag rather than inferring intent from the
   transport.
3. **OCR has no cloud fallback** (task #17). It is the only role without a
   `virtualInference.mode` entry, so it runs solely on a LAN PaddleOCR model
   that has discarded 1,578 outputs. The salvage weakens this case
   considerably — re-measure the rejection rate after a full run before
   spending on a vision model.
4. `ingestion-pipeline.test.ts` was already failing before this work, so the
   zero-vector guard has **no test covering it**. Verified by reasoning and
   against the live corpus, not by a green suite.
5. `9eb1600e` completed: 420 missing → 12 (1205/1220 indexed).

## Amendment 2026-12-24 — a repair can remove good rows

**Done (2026-12-24, not deployed).** A synthetic repair showed the first three faults. The fourth was read in code. The line numbers are from before the
change, in `src/app/api/documents/[id]/reindex-pages/route.ts`.

| Fault | Where |
|---|---|
| The repair deletes every row of a page, exhibit rows too | `:571` |
| It works out exhibit ranges from the requested pages only, so a range that starts earlier is missed | `:469-478` |
| It does not limit the new exhibit rows to the requested pages, so other pages can get double rows | `:481-501` |
| The new rows have no `recordStatus` and no summary. An empty status passes the "not a draft" filter (`src/lib/vector/vector-store.ts:322-323`, `:1038-1039`) | `:500-511` |

**Work:** load the ranges for the whole document, limit new rows to the requested pages, and set `recordStatus`.

**Acceptance:** repair one page in the middle of a synthetic exhibit range, in a draft document. The page keeps its
exhibit text, no other page gains rows, and the new rows are marked as draft.

**What changed:**

- `src/lib/ingestion/repair-exhibits.ts` takes the exhibit ranges, the motion sections and the image list from the whole
  document. It returns exhibits for the requested pages only.
- New rows get the `recordStatus`, the case name and the summary.
- An old exhibit row stays when the repair reads no new text for its image.
- The acceptance row passes: `reindex-pages/__tests__/repair-exhibit-rows.test.ts` runs the real route, chunker and
  vector store on synthetic pages.
- On a page in an exhibit or motion range, page OCR and the exhibit step can read the same image. The text then goes into
  the exhibit row only, and the page row gets the text layer, as after a full ingest. A scan outside every range gets the
  text in both rows, and so does a page with `forceOcr`. A full ingest does that too.
- A repair of a page with an image now reads the text of the whole document and its image list, for each batch. If the
  page can have an exhibit, it also decodes every image of the document. A synthetic document with 300 page-size images
  took 26 seconds. No one has timed a real record. Pages that need image OCR had this cost before.

**Fixed (2026-12-24): a repair took the line numbers from a reporter's record page.** The repair read the text without
line breaks (`extractTextForPages`). Now it reads a reporter's record by line, as a full ingest does
(`extractTextForRRPages`), and sets the lines and speakers with the same code (`transcript-stamps.ts`).

- The filing type or the document type is enough to name a reporter's record. The two can disagree: one large volume had
  the document type "Notice".
- Test: `reindex-pages/__tests__/repair-transcript-lines.test.ts`. Six of its eight tests fail on the old code.
- Read-only check on 179 real pages of 21 volumes: no page lost its line range. 165 pages gave the same rows as the full
  ingest. Three first pages got line 1, which the ingest had dropped. The others differ in where the text is cut.
- Still open: a repair does not add the PDF comments of a page (`annotations`) to its rows, as a full ingest does.

**Fixed (2026-12-24): pages with no rows because OCR read only a small picture.** 26 pages of 6 documents had no rows. The
embedding did not fail: the pages had no text. Causes:

- The ingest of 2026-12-15 did no page OCR in an exhibit or motion range, also when the exhibit step returned nothing.
  Task 94 fixed this later.
- OCR of the picture on the page can fail the quality gate, while a drawing of the full page passes.
- OCR of the picture can return a few words, such as a stamp. The repair kept these and stopped. The full ingest dropped
  them and stopped. Both now draw the full page once, and keep the longer text.
- The repair did not draw a page that had a short label as text. Now it does.

Result on the server: 20 of the 26 pages have rows. Three are photos and three are blank or almost blank. No other row
changed.

**Fixed and deployed (2026-12-24): the app took a cut OCR answer as a full one.** Ollama 0.34.0 and 0.34.1 can stop in the
middle of a page and still answer 200, with `done: false`, no `done_reason` and only the first part of the text. The same
image is cut at the same place each time, so the same request again does not help.

- `ollama-ocr-engine.ts` now asks again with the image at 95 %, then 80 % width, then with the loop backups. On two real
  cut pages, 95 % and 80 % read both in full. 60 % was cut on both, and `repeat_penalty` 1.3 on one.
- If every try is cut, the longest part is kept and marked `truncated`. A cut table is never kept. The OCR cache does not
  keep a cut page. An answer with `done_reason: length` is marked too.
- A finished backup that holds less text than the cut answer is not accepted. If a backup request fails, the cut text is
  kept.
- The page repair keeps the old rows and the cached text of a page when the new reading gives no text and the page is not
  blank. Before, it deleted them and reported success.
- Tests: `ollama-ocr-cut-answer.test.ts` and `repair-transcript-lines.test.ts`.
- Still open in the page repair: it deletes the old rows before it inserts the new ones, so a failed insert loses them. It
  does not compare the new text with the old. It has no lock against two calls on one document. With `forceOcr` it can
  drop the text of the second image on an exhibit page.
- The three OCR servers now run Ollama 0.40.25, which reads both pages to the end. The old containers are kept, stopped,
  as `ss-ocr-before-0.40.25`. The first model load in a new container takes 70 to 80 s.

**Count of older pages (2026-12-24, read-only).** All 1,344 pages with OCR text were read again and compared with their
index rows:

| Result | Pages |
|---|---|
| Same text (85 % or more of the words found) | 945 |
| Some difference | 171 |
| Start found, end missing | 60 |
| Much missing in another pattern | 43 |
| Not comparable: the new reading looped, did not finish, or had under 40 words | 125 |

So 103 pages miss much text. A cut answer is not proven as the cause for all of them: on 25 the stored text matches and
then stops. A second OCR model read 26 of the 103 and confirmed at least half of the missing words on 17. The count did
not cover text read from exhibit images as such, or pages with a text layer.

Two repaired pages of the largest volume have about a quarter fewer different words than a direct reading. The cause is
not known.

**Repair of the 103 pages (2026-12-24).** Each page kept its old rows in a backup. The new rows stayed only when they
were better than the old ones against a fresh reading, or held clearly more words at about the same score:

| Result | Pages |
|---|---|
| New text kept | 84 |
| Same text came back | 13 |
| Old text put back | 6 |

- On the pages with new text, the median match with a fresh reading went from 49 % to 77 %. Over all pages, those under
  60 % went from 73 to 32. The fresh reading makes mistakes too, so a low score does not prove a bad page.
- No row outside the 103 pages changed. The 6 restored pages have identical rows and vectors. No page lost its line
  numbers. Pages with line numbers went from 1 to 13.
- One page has much more text now, but the fresh reading failed, so nothing confirms the new text.

**The 10 pages that stayed wrong (fixed and repaired on 2026-12-25, commit `64c11c01`):**

- 5 pages have a text layer that does not match the page: a broken font, or no spaces between the words. The structure
  step compared only the length of the OCR text and of the blocks. It now compares the words too. The chunks of the text
  layer stay as they are, and the OCR text gets its own chunks (`block_type` = `page_ocr`), numbered after all others.
  `page-text.ts` reads them as a separate text, so a quote over a page end still matches.
- 5 scanned pages missed much text. OCR read one picture of the page, or a drawing with more contrast, and looped or
  skipped lines. The plain drawing of the page reads well. The repair now always reads it too, and `page-reading.ts`
  keeps the better text. The ingest does so when a page has more pictures or the text is only a part.

| Check | Result |
|---|---|
| Pages that kept the new text | 10 of 10 |
| Words of a second OCR model found in the index, 9 pages | before 0.00 to 0.57, after 0.93 to 1.00 |
| The tenth page | the second model looped, so it proves little; different words 103 before, 181 after |
| Rows on all other pages | 0 removed, 0 changed, 0 added |
| Documents and keyword index | 99 `INDEXED`, all 46,570 chunks in the keyword index |

**Chunk numbers after a repair (fixed on 2026-12-27, commits `7558f607` and `bd5b391c`):**

A repair numbered its new chunks from 0. In 18 of 99 documents some numbers were there twice, and then `page-text.ts`
joined no two chunks of the document. `VectorStore.replacePages` now puts new chunks in the place of the old ones and
moves the later rows in one step (`chunk-numbers.ts`). A gap that can mean a lost chunk stays a gap. If the rows cannot
move, the text is still written, and the quote check stays careful.

The 18 documents got new numbers. The numbers from before the repairs came from an older table version, so nobody had to
guess whether a chunk was lost.

| Check on the 18 documents | Result |
|---|---|
| Rows with a new number | 14,650 of 22,672; no number is there twice, no gap |
| Text, vectors and other columns of all 46,570 rows | 0 changed |
| Quotes inside one chunk, sample of 2,440 | exact before 1,978, after 2,028, none lost |
| Quotes over the end of a page that was not repaired, sample of 1,535 | exact before 35, after 1,409 |
| Quotes over the end of a repaired page, all 199 | exact before 0, after 172 |

The sample quotes hold no printed line numbers. A quote that holds one can now give `different-number` in these documents,
as it already did in all the others. That is the rule of task 90: a printed line number is not a word of the page.

The other 27 are places where the index shows that text can be missing, or a printed number is in the way.
Backup of the old numbers: `/data/v1/backups/renumber-20261227/plan.json`.

**Still open:**

- About 40 more live OCR pages seem to have a bad text layer (known English words under 20 %). In a trial of an earlier
  version of the rule, normal use changed 9 of 418 pages. The others need a repair with `forceOcr`. Look at them first:
  lists of names and codes look the same.
- On a page with a bad text layer, search can find both texts. A number that OCR misread can match a quote with that
  wrong number.
- A cut table of numbers can lose to a whole reading with up to 10 % fewer numbers.
- After a stopped ingest, a page read from `PageCache` can miss the mark for a bad text layer.
