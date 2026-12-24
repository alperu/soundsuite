# Index an exhibit image on every page that shows it

**Status:** Done (2026-12-24, not deployed) · **Effort:** S · **Priority:** P1 · **Created:** 2026-12-24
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

The line numbers are from before the change.

Verified on synthetic data: one image on pages 3, 9 and 14 gave exhibit text for page 3 only.

**A second fault, verified:** on a page with much text and several images, the extractor
copies the whole page text once for each image (`exhibit-extractor.ts:427-441`). In the local copy, 849 exhibit
texts appear two or more times on the same page, in 10 documents. A review count by chunk gave 1,188 in 14.

Check on a copy of the local store: 432 exhibit pages have two or more images. On 312 of them, in 9 documents,
every image has the same text. That is 1,129 extra rows. The number of copies is the number of images.

## Approach

Remove the page skip. The OCR cache does not stop a second call for the same image in two cases: OCR rejected it
(`ocr-engine.ts:129-131`), or the first call still runs. So the extractor makes one call for each distinct image.

## Work

| # | Item | Status |
|---|---|---|
| 1 | Write an exhibit entry for every page that shows the image. | ✅ In both extractor paths. |
| 2 | Check that two copies read at the same time do not both call OCR. Do not retry a rejected image once for each page. | ✅ One call for each image, whatever its result. |
| 3 | Keep a guard for letterheads and logos: a size limit, and a cap or a "repeated" mark. | ✅ First copy only, when the image is under 250,000 pixels, on more than 10 pages, or on more than half of the document. A later copy on a page with 200 or more characters of text is skipped: there the row would hold the page text again, not the text of the image. The log counts the rest. |
| 4 | Skip page OCR only where the extractor returned text. | ✅ An OCR error on such a page does not fail the document. |
| 5 | Change the old test on purpose. | ✅ |
| 6 | For the second fault: count images on a page against copies of its text. If they match, write the page text once. | ✅ They match. The other images keep an entry without text. |

## Risks

- A logo on 200 pages could add 200 rows. Item 3 must ship with item 1.
- The limits in item 3 are a judgement. The PDF files are not on the machine, so nobody measured them. A real
  exhibit on more than 10 pages still gets exhibit text on its first page only. Page OCR covers its other pages when
  they have under 50 characters.
- Item 4 adds OCR time: exhibit pages with no text now go to page OCR. An image that pages share goes to page OCR
  once. But when it gives no text, each page is drawn and read once. On 50 synthetic pages with one background that
  OCR rejects, that is 52 calls. Before this task it was 1, and the pages stayed without text.
- In a reporter's record, a scanned exhibit page can now get page text. If the scan shows a numbered transcript, a tool
  can read those numbers as lines. This was so before for scanned pages outside an exhibit range.
- Three tests in the extractor suite already fail for another reason. Note them before you start.

## Acceptance

| Check | Expected | Before |
|---|---|---|
| One synthetic image on pages 3, 9 and 14 | Text for all three pages, one OCR call | Fails: page 3 only |
| A small logo on 50 pages | Does not add 50 rows | — |
| A large letterhead on 6 digital pages of 20, or on every page of a short document | One row | — |
| A page in an exhibit range where the extractor found nothing | Page OCR runs | Fails |

All rows pass now: `exhibit-extractor.test.ts` and `page-ocr-outcomes.test.ts` in `src/lib/ingestion/__tests__/`.

**To test it as the cause in the field report:** run [the checks](./README.md#the-two-misses--candidate-causes) for
the third copy, on the served store. Keep the output outside the repo.

## Out of scope

- Re-indexing old documents. Decide that after the check above.
