# Index an exhibit image on every page that shows it

**Status:** Proposed · **Effort:** S · **Priority:** P1 · **Created:** 2026-12-24
**Report:** [`REPORT-v18-citation-check-field-report.md`](../MCP-Improvements/REPORT-v18-citation-check-field-report.md)
**Depends on:** nothing

Counts, field names and code citations only. No case data.

## Problem

The same exhibit is often attached more than once in a record. The extractor keeps the first copy of an
image and skips the rest. Later pages get no exhibit text. The log shows only a count.

Page OCR does not help, because it skips every page in an exhibit range. A later copy then depends on a
second OCR step that runs only for some pages.

This partly fits "one exhibit, three copies, one missing" in the field report. **It is a candidate, not the known
cause.** Alone, the skip leaves exhibit text on the first copy only. The report found two copies, so one of them
must have got its text another way.

## What we have

| Fact | Where |
|---|---|
| Repeated images are skipped, one list for each document | `src/lib/ingestion/exhibit-extractor.ts:336-353`, `:540-551` |
| A test expects this | `src/lib/ingestion/__tests__/exhibit-extractor.test.ts:324-342` |
| Page OCR skips pages in an exhibit or motion range | `src/lib/ingestion/ingestion-pipeline.ts:1730-1733` |
| Figure OCR runs only above a text limit | `src/lib/ingestion/structure-producer.ts:111-118` |
| OCR results are already cached by image | `src/lib/ingestion/ocr-engine.ts:102-133` |

Verified on synthetic data: one image on pages 3, 9 and 14 gave exhibit text for page 3 only.

**A second fault, diagnosed and not verified:** on a page with much text and several images, the extractor
copies the whole page text once for each image (`exhibit-extractor.ts:427-441`). In the local copy, 849 exhibit
texts appear two or more times on the same page, in 10 documents. A review count by chunk gave 1,188 in 14.

## Approach

Remove the page skip. The OCR cache already stops a second OCR call for the same image, unless OCR rejected it:
rejected results are not cached (`ocr-engine.ts:129-131`).

## Work

| # | Item | Status |
|---|---|---|
| 1 | Write an exhibit entry for every page that shows the image. | ☐ |
| 2 | Check that two copies read at the same time do not both call OCR. Do not retry a rejected image once for each page. | ☐ |
| 3 | Keep a guard for letterheads and logos: a size limit, and a cap or a "repeated" mark. | ☐ |
| 4 | Skip page OCR only where the extractor returned text. | ☐ |
| 5 | Change the old test on purpose. | ☐ |
| 6 | For the second fault: count images on a page against copies of its text. If they match, write the page text once. | ☐ |

## Risks

- A logo on 200 pages could add 200 rows. Item 3 must ship with item 1.
- Three tests in the extractor suite already fail for another reason. Note them before you start.

## Acceptance

| Check | Expected | Today |
|---|---|---|
| One synthetic image on pages 3, 9 and 14 | Text for all three pages, one OCR call | Fails: page 3 only |
| A small logo on 50 pages | Does not add 50 rows | — |
| A page in an exhibit range where the extractor found nothing | Page OCR runs | Fails (read in code) |

**To test it as the cause in the field report:** run [the checks](./README.md#the-two-misses--candidate-causes) for
the third copy, on the served store. Keep the output outside the repo.

## Out of scope

- Re-indexing old documents. Decide that after the check above.
