# MCP Report v18 — a citation check in the field, then checked against the code

**Part 1:** field report, 2026-12-19 · **Part 2:** code check, 2026-12-24
**Status:** documents only. No source code changed.

Counts, field names, code citations and synthetic examples only. No case data. Quoted phrases are
described, not reproduced.

---

# Part 1 — Field report (2026-12-19)

**Job:** check every record citation in a 56-page appellate brief, one by one.
**Tools:** the native `sound-suite-local` tools, `local` MCP profile.

## Verdict

Sound Suite is good at finding where a quoted phrase appears. It cannot yet check the citations of a
brief by itself.

- It found quotations on image-only record pages that the PDF's own text layer could not see. No other
  tool in the job could do that quickly.
- It could not do the whole job, for five reasons: few documents indexed, pages missing inside indexed
  documents, very large responses, no page filter, and no page and line fields for transcripts.

The check was done against the record files. Sound Suite was a second source for the image pages.

## What was run

| # | Tool | Scope | Pattern | Limit | Strategy | Result |
|---|---|---|---|---|---|---|
| 1 | `corpus_status` | one case | — | — | — | 17 of 103 documents indexed (16.5%); corpus 96 of 403 (23.8%); 44,041 chunks |
| 2 | `scan_for_pattern` | all cases | 7 branches | 40 | `fts+regex`, pool 200 | 40 rows, `nextCursor` present, 70 KB |
| 3 | `scan_for_pattern` | one case | 15 branches | 200 | `full-scan`, 12,895 chunks | 99 rows, no `nextCursor`, 122 KB |
| 4 | `scan_for_pattern` | all cases | 8 branches | 60 | `full-scan`, 8,966 chunks before the page filled | 60 rows, `nextCursor` present, 108 KB |

A row was about 1.7 KB on average. The largest was 4.3 KB.

## What worked

1. **OCR text of image pages is searchable.** Thirteen quotations on scanned pages were found at the
   cited page. The PDF text layer has only a caption there.
2. **Line-number tolerance.** A phrase that crosses a printed line number matched, and a warning said so.
3. **Glyph folding.** Curly quotes and dashes from the brief matched the stored form.
4. **Self-reporting.** Every result named its strategy, its pool or scanned count, and its warnings.
5. **Page numbers.** For the clerk's record, `page` equals the record page number.
6. **Speed.** A full scan of 12,895 chunks returned without delay.

## What did not work

1. **Too few documents are indexed to prove an absence.** Two sources that the brief cites many times
   returned nothing: the other side's brief, and a supplemental clerk's record from a related case.
2. **Pages are missing inside documents marked INDEXED.** The report calls this its most important
   finding.
   - One exhibit appears three times in the record. A phrase from it was returned for two of the pages
     and not for the third, in a scoped full scan with no `nextCursor`. The third page was read by eye
     and holds the phrase.
   - On another page, two phrases were found and a third was not.
   - One short phrase that is on at least three pages returned zero rows.
   - `corpus_status` counts documents, not pages, so nothing warns about this.
3. **Responses are too large.** All three scans went over the client's limit. A citation check needs
   `document`, `page` and `match`. Each row also carries the full text and eleven other fields.
4. **No page filter.** One phrase appeared in 17 places. The question is "is it on this page of this
   document". The tool answers "here is everywhere it is".
5. **One common branch crowds out the others.** In scan 4, one branch took 25 of the 60 rows.
6. **Transcripts have no page and line fields.** `page` is the PDF page. Line numbers are only in the
   text.
7. **No batch check.** The job was 147 quotation fragments. No call takes a quotation, a document and a
   page, and says whether it is there.

## What was used instead

| Method | Fragments |
|---|---|
| PDF text layer of the cited page | 92 |
| OCR of the cited page | 23 |
| Sound Suite hit at the cited page, or the page image read by eye | 18 |
| Source file of an attached tab | 7 |
| Source file of a document cited from another filing | 1 |
| Script error (text already checked elsewhere) | 2 |
| Definitions of short forms, and one filing cited without a record page | 4 |
| **Total** | **147** |

Also checked: 22 transcript line ranges, and 49 paraphrased citations (word overlap, then eight read by
hand). Thirty quotations from case law were not checked again.

## Recommendations, in the report's order

1. A `verify_citation` tool: a list of quotations with document and page in, a verdict for each out.
2. A page filter on `scan_for_pattern`.
3. Compact output, with a bounded snippet.
4. Page coverage in `corpus_status` and in the absence sentence.
5. Grouping by branch, with a limit for each branch.
6. Line fields for transcripts.
7. OCR-tolerant matching, opt-in and labelled.
8. Index the remaining documents, briefs and supplemental records first.

## Open questions

- Why did the third copy of the exhibit page return nothing?
- Why did the short phrase return zero rows when its neighbours on the same pages matched?
- Can `whereClauses` filter by page today, and how?

---

# Part 2 — Check against the code (2026-12-24)

## How to read this part

- **Verified** means a reader ran it or read the code, and a second reader repeated the check.
- **Diagnosed, not verified** means the code makes it likely, but nobody has shown it.
- When these files were written, only `scan-for-pattern.ts` was opened again. The other line numbers
  come from the two checks.
- The field report is redacted, so nobody could repeat its two misses.

**Three stores appear below. Do not mix their counts.**

| Store | Chunks | Documents indexed |
|---|---|---|
| The report's store, 2026-12-19 | 44,041 | 96 of 403 |
| The store the MCP server serves, 2026-12-24 | 46,555 | 99 of 437 |
| A local copy on the development machine, 2026-12-24 | 40,837 | 92 of 159 |

The served store may be the report's store some days later. That is not confirmed. Most counts below come
from the **local copy**. Use them to choose a design. Do not use them to size the report's problem.

## The main result

The report is right about what is missing. The check also found faults that the report could not see. In
each one, the tool can give a short or wrong answer and still sound complete:

1. The server can search an old copy of the table and then say "proven absent" about the new one.
2. The keyword index covers none of the rows, on the server and in the local copy. Keyword search then loses
   matches with no warning.
3. The scan matches text that the indexer added, not only text on the page.
4. "Proven absent" can be false even when the index is healthy.

Fix these before new features. A citation checker built on top of them would repeat their errors.

## Answers to the open questions

### Can `whereClauses` filter by page today?

**Yes. Verified on both search paths.**

```json
"whereClauses": ["document_id = '<documentId>'", "page_number IN (2, 3)"]
```

- `page_number = 3` and `page_number BETWEEN 2 AND 4` also work.
- Do not put quotes around the number. `page_number = '3'` fails.
- `page` and `pageNumber` fail, and the error does not name the right column.
- The number is the PDF page, not the printed transcript page.
- Put `document_id` in the filter. A page number means nothing across documents.
- **Do not trust "proven absent" with a filter.** The sentence still names the whole case, even when the
  filter matched no chunk (`scan-for-pattern.ts:1026`, `:1151`, `:1172`).
- **Do not use `OR`.** It can return rows from another case
  ([task 88](../tasks/88-where-clause-safety.md)).

### Why did the third copy return nothing?

**Not settled.** These are candidates, most likely first. More than one can be true.

| # | Candidate | Check that tells it apart |
|---|---|---|
| 1 | The row was returned, but `match` named another phrase. The scan had 15 branches and each row names one hit (`scan-for-pattern.ts:1298-1301`). | Search the row text in the saved output of scan 3 for the phrase. No server needed. |
| 2 | A repeated image was skipped. The extractor keeps the first of several identical images (`exhibit-extractor.ts:336-353`). Page OCR also skips pages in an exhibit range (`ingestion-pipeline.ts:1730-1733`). | Run `pdfimages -list` on the three pages. The same object id, with exhibit rows only on the first page, points here. Also compare text-layer length and exhibit range. |
| 3 | OCR read the page, then a later stage replaced its text (`ingestion-pipeline.ts:1937-1938`, `structure-producer.ts:111`, `:147`). | Compare the stored OCR length with the chunk text length for that page. |
| 4 | OCR was empty, rejected, or under 100 characters, and was dropped (`ingestion-pipeline.ts:1935-1964`). | Read the ingest log for that page. No lasting record exists today. |
| 5 | OCR read the words differently on that copy. | Compare the stored text of the three pages. |
| 6 | The chunker cut the phrase out of a long figure (`structured-chunker.ts:274`). | A figure row of about 2,048 characters points here. |
| 7 | The phrase crosses two chunks or two pages. | Join the chunks of the page in order, and test again. |
| 8 | A page repair removed the exhibit rows. | Check whether the document was ever repaired. |

First count the chunks for that page. Zero chunks rules out 1, 6 and 7.

### Why did the short phrase return zero rows?

**Not settled.** The report does not say which scan it was.

| # | Candidate | Check that tells it apart |
|---|---|---|
| 1 | Its rows came back under another branch name. Its neighbours matched on the same pages, which fits. | Search the saved row text for the phrase. |
| 2 | The chunker dropped it: a heading before another heading, a last heading, a short figure, or a header or signature (`structured-chunker.ts:252-255`, `:272`, `:282-287`). | Look for the phrase in the stored page blocks, then in the chunks. |
| 3 | A character such as `$` or `(` was read as regex. | Run the phrase alone, escaped. |
| 4 | A hyphen, a space before punctuation, or a speaker label broke it. | Run it with looser gaps. |
| 5 | OCR text under 100 characters was dropped. | Read the stored page text. |
| 6 | It crosses two chunks or two pages. | Join the chunks and test again. |
| 7 | Scans 2 and 4 only: the page filled first. Both had a `nextCursor`. | Follow the cursor, or run the phrase alone. |
| 8 | Scan 2 only: keyword search lost it (tasks 84 and 86). | Force a full scan in the same scope. |

The keyword index fault cannot explain scans 3 and 4, because both were full scans. The old-table fault
probably does not explain the misses either: the scan and the count seem to have agreed that day.

## Findings

Paths are short. `scan` is `src/lib/mcp/tools/scan-for-pattern.ts`. Ingestion files are in
`src/lib/ingestion/`.

### Search

| Finding | Verdict | Where | Task |
|---|---|---|---|
| A full scan reads an old copy of the table. On the served store it read 44,041 chunks and said "proven absent from the 46,555 indexed chunks". A later scan read all 46,555. | Gap seen once, closed now. Cause on the server: diagnosed, not verified | `src/lib/mcp/get-tool-registry.ts:83-88`, `src/lib/vector/vector-store.ts:208-215`, `src/lib/mcp/corpus-denominator.ts:165-166` | [83](../tasks/83-search-the-current-table.md) |
| The keyword index covers 0 of 46,555 rows on the server and 0 of 40,837 in the local copy. Locally, one case returned 1 row for a word that 12,319 chunks hold. No warning, no cursor. | Coverage verified on both (server: read-only `indexStats`, 2026-12-24). Lost matches verified locally | `src/lib/vector/vector-store.ts:252`, `:335`; `scan:982-983`, `:1144` | [84](../tasks/84-keyword-index-coverage.md) |
| 37,875 of 40,837 chunks (local copy) start with text the indexer added. 12,353 of them hold a machine-written summary. The scan matches it like page text. | Verified | `structured-chunker.ts:126-136`, `langchain-text-chunker.ts:154-162`, `ingestion-pipeline.ts:712-724` | [85](../tasks/85-scan-matches-added-text.md) |
| "Proven absent" for a word inside a longer token, or a word whose stem is a stopword | Verified on synthetic data | `scan:228-238`, `:984`, `:1144` | [86](../tasks/86-false-proven-absence.md) |
| A cursor from one query works for another and skips rows | Verified | `scan:598-601`, `:858` | [87](../tasks/87-cursor-fingerprint.md) |
| A raw clause with `OR` leaves the case scope and the draft filter | Verified | `src/lib/vector/vector-store.ts:1044-1050` | [88](../tasks/88-where-clause-safety.md) |
| With a page filter, a zero still claims absence from the whole case | Verified | `scan:1026`, `:1151`, `:1172` | [89](../tasks/89-page-filter-and-its-denominator.md) |
| Each row names only the leftmost hit | Verified | `scan:1298-1301` | [92](../tasks/92-status-for-each-phrase.md) |
| One common phrase fills the page, and nothing says which phrases were not reached | Verified | `scan:790-830` | [92](../tasks/92-status-for-each-phrase.md) |
| Rows carry the full text and there is no way to ask for less | Verified | `scan:670-731`, `:1362-1389` | [31](../tasks/31-result-size-economy.md) |
| Hyphen splits, labels after a line number, and spaces before punctuation are missed | Verified on synthetic data | `scan:403-420`, `:465` | [99](../tasks/99-ocr-tolerant-matching.md) |
| Scan rows have no draft mark | Verified | `scan:1362-1389` | [32](../tasks/32-draft-semantics-reconciliation.md) |

### Pages and ingestion

| Finding | Verdict | Where | Task |
|---|---|---|---|
| No chunk crosses a page. A quote over a page break matches in neither chunk. | Verified | `langchain-text-chunker.ts:226-236`, `structured-chunker.ts:103-104` | [90](../tasks/90-shared-quote-and-page-text.md) |
| The structured chunker has no overlap at all | Verified | `structured-chunker.ts:200-203` | [21](../tasks/21-chunk-overlap-defect.md) |
| Headings and figure text are lost on pages that do have chunks | Verified | `structured-chunker.ts:252-255`, `:272-274`, `:282-287` | [93](../tasks/93-chunker-drops-page-text.md) |
| Repeated images are read once and indexed on one page | Verified. As the cause of the miss: candidate only | `exhibit-extractor.ts:336-353`, `:540-551` | [94](../tasks/94-repeated-exhibit-images.md) |
| Good OCR text can be replaced by a thin text layer | Verified | `ingestion-pipeline.ts:1937-1938`, `structure-producer.ts:111`, `:147` | [95](../tasks/95-keep-ocr-text.md) |
| INDEXED means at least one vector exists. No tool reports pages. | Verified | `ingestion-pipeline.ts:1412-1423`, `src/lib/mcp/tools/corpus-status.ts:67-100` | [96](../tasks/96-page-coverage.md) |
| Empty, short and rejected OCR ends as a normal finish | Verified | `ingestion-pipeline.ts:1935-1964`, `exhibit-extractor.ts:452-475` | [97](../tasks/97-ocr-outcome-per-page.md) |
| A page repair can lose exhibit rows and the draft mark | Diagnosed, not verified (read in code) | `src/app/api/documents/[id]/reindex-pages/route.ts:469-511`, `:571` | [52](../tasks/52-partial-index-repair.md) |

### Transcripts, routes and indexing

| Finding | Verdict | Where | Task |
|---|---|---|---|
| 959 of 12,457 transcript chunks (local copy) have a stored line range. It covers the chunk, not the phrase. | Verified | `ingestion-pipeline.ts:1109-1123` | [98](../tasks/98-transcript-lines.md) |
| No printed transcript page is stored | Verified | `pdf-parser.ts:694-700` | [98](../tasks/98-transcript-lines.md) |
| The scan cites a supplemental record as a plain one: `CR 20`, not `Supp. CR 20`. The server holds 11 supplemental records. | Verified (formatter run on synthetic input; server count read-only) | `scan:1336-1343` | [101](../tasks/101-lock-rr-and-cr-citations.md) |
| A page number can be cited as a transcript line, such as `RR 7:7`, in three tools | Verified on synthetic data | `scan:1352-1356`, `query-case-knowledge.ts:737`, `get-chunk-context.ts:531` | [101](../tasks/101-lock-rr-and-cr-citations.md), [98](../tasks/98-transcript-lines.md) |
| Only the deep search route has an access check | Verified by reading. No live request sent | `src/app/api/search/deep/route.ts:31` | [100](../tasks/100-search-route-guards.md) |
| The bulk tool cannot put briefs first, but the parse route already takes chosen files | Verified | `promotion.ts:142-147`, `src/app/api/cases/[id]/parse/route.ts:60-129` | [35](../tasks/35-bulk-promotion.md) |

## Page gaps in the local copy

These are local figures. The page gaps of the report's store are still not measured.

| Measure | Local copy |
|---|---|
| Pages in indexed documents | 8,307 |
| Pages with no chunk | 10, in 2 documents |
| Pages whose chunks lack over 20% of the page's distinct words | 345 of 5,407 compared, in 40 documents |
| Headings not found in their page's chunks | 3,956 of 14,021 |
| OCR pages that lost half or more of their OCR text | 91 of 890 |

**"The page has a chunk" does not mean "the page is searchable".** A count of empty pages alone would
probably not have shown the report's misses. The word and heading counts are upper bounds.

## Corrections to Part 1

- **"That is OCR variance, not absence."** Not shown. The chunker also drops text from pages that have
  chunks.
- **"`whereClauses` may allow it."** It does. See above.
- **"No `nextCursor`" as a sign of a complete answer.** True for a full scan of the table copy that the
  server holds. Not safe for keyword search today.
- **Fields such as `ocrFuzzy`.** The tasks use a reason beside each verdict instead. A loose match must
  not read as an exact quotation.

## From recommendation to task

| # | Recommendation | Task |
|---|---|---|
| 1 | `verify_citation` | [91](../tasks/91-verify-citation.md), after [90](../tasks/90-shared-quote-and-page-text.md) |
| 2 | Page filter | [89](../tasks/89-page-filter-and-its-denominator.md), with [87](../tasks/87-cursor-fingerprint.md) and [88](../tasks/88-where-clause-safety.md) |
| 3 | Compact output | [31](../tasks/31-result-size-economy.md), amended |
| 4 | Page coverage | [96](../tasks/96-page-coverage.md); [24](../tasks/24-completeness-object.md) amended. The faults behind the gaps: [93](../tasks/93-chunker-drops-page-text.md), [94](../tasks/94-repeated-exhibit-images.md), [95](../tasks/95-keep-ocr-text.md), [97](../tasks/97-ocr-outcome-per-page.md) |
| 5 | Grouping by branch | [92](../tasks/92-status-for-each-phrase.md) |
| 6 | Transcript lines | [98](../tasks/98-transcript-lines.md) |
| 7 | OCR-tolerant matching | [99](../tasks/99-ocr-tolerant-matching.md) |
| 8 | Index the rest | [35](../tasks/35-bulk-promotion.md), amended |
| — | Not in the report: wrong or short answers | [83](../tasks/83-search-the-current-table.md), [84](../tasks/84-keyword-index-coverage.md), [85](../tasks/85-scan-matches-added-text.md), [86](../tasks/86-false-proven-absence.md) |
| — | Not in the report: record citations | [101](../tasks/101-lock-rr-and-cr-citations.md) |
| — | Not in the report: access check | [100](../tasks/100-search-route-guards.md) |

The build order is in [`../tasks/README.md`](../tasks/README.md).

## Not done

- Nobody compared a stored page with its image. The source PDFs were not at their stored paths.
- Nobody measured how many matches the server loses. Only the index coverage was read there.
- No current test catches these scan faults. All four scan suites pass.
