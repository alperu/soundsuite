import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db/prisma';
import { createLogger } from '@/lib/logger';
import { getRedis, isRedisAvailable } from '@/lib/redis';
import { PIPELINE_STAGES } from '@/lib/pipeline-stages';
import { lancedbPath } from '@/lib/profiles';
import { scheduleIndexUpdate } from '@/lib/vector/index-update';
import { betterReading, readDrawnPage } from '@/lib/ingestion/page-reading';
import type { OCRResult } from '@/lib/ingestion/ocr-engine';

const logger = createLogger('reindex-pages');

/** Shorter OCR text from a picture can be a stamp or a label. Same value as a full ingest. */
const MIN_OCR_TEXT_LENGTH = 100;

/**
 * Publish stage progress to the same Redis key the main pipeline uses, so
 * the document card shows real progress instead of a perpetual "Starting...".
 */
async function publishProgress(
  documentId: string,
  stage: string,
  detail: string,
  progress: number,
  /**
   * The pages this round is repairing.
   *
   * Published so the card can say WHICH pages are being fixed instead of a
   * bare "Repairing missing pages…". On a 1,521-page volume that label told
   * the operator nothing they could check, and during a long repair the
   * natural question is "fixed what?".
   */
  pages?: number[],
): Promise<void> {
  try {
    if (await isRedisAvailable()) {
      const key = `soundsuite:doc_progress:${documentId}`;
      const stageIndex = (PIPELINE_STAGES as readonly string[]).indexOf(stage);
      await getRedis().hmset(key, {
        stage,
        detail,
        progress: String(Math.round(progress)),
        stageIndex: String(stageIndex >= 0 ? stageIndex : 0),
        totalStages: String(PIPELINE_STAGES.length),
        ...(pages && pages.length > 0 ? { pages: pages.join(',') } : {}),
      });
      await getRedis().expire(key, 300);
    }
  } catch { /* non-critical */ }
}

async function clearProgress(documentId: string): Promise<void> {
  try {
    if (await isRedisAvailable()) await getRedis().del(`soundsuite:doc_progress:${documentId}`);
  } catch { /* ignore */ }
}

/**
 * Reject instead of hanging forever.
 *
 * `embed()` has no internal deadline, and the embedding role can stop
 * answering without closing the socket (a sidecar mid-eviction, a cloud
 * request that never completes). The repair route's error path is sound — it
 * restores the document's previous status — but it can only run if something
 * throws. This makes sure something does.
 *
 * The underlying request is not cancelled; it is abandoned. That is
 * deliberate: the point is to free the document's status, and an orphaned
 * HTTP request costs far less than a document wedged in FIXING_PARTIAL.
 */
async function withEmbedDeadline<T>(work: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(
            `Embedding timed out after ${Math.round(timeoutMs / 1000)}s on ${label}. `
            + `The embedding provider accepted the request and never answered.`,
          )),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * POST /api/documents/[id]/reindex-pages
 * Selectively reindex specific pages of a document without clearing the whole index.
 * Body: { pages: number[] }
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  let previousStatus: string | null = null;

  try {
    const body = await request.json();
    const pages: number[] = body.pages;
    // forceOcr: re-OCR every listed page regardless of extracted text
    // density. Used to repair pages whose embedded text layer is garbage
    // (e.g. clerk-scan layers with no word spacing) — dense enough to skip
    // the normal density gate, but useless for search.
    const forceOcr: boolean = body.forceOcr === true;
    // Optional overall-job context from batch runners: shows "page X of the
    // WHOLE repair" on the document card instead of per-batch progress that
    // resets every request (task #6).
    const overall: { done: number; total: number } | null =
      body.progress && Number.isFinite(body.progress.done) && Number.isFinite(body.progress.total)
        ? { done: Number(body.progress.done), total: Number(body.progress.total) }
        : null;
    // Status overrides — used by the "Fix Partial" flow (fix-partial/route.ts)
    // so the document card reads "FIXING PARTIAL" instead of generic
    // "PROCESSING" for the whole repair, not just the instant before this
    // request lands. Default preserves the original hardcoded behavior for
    // every existing caller (vector-viewer.tsx, draft-chat-panel.tsx).
    const processingStatus: string = typeof body.processingStatus === 'string' ? body.processingStatus : 'PROCESSING';
    const statusAfterSuccess: string = typeof body.statusAfterSuccess === 'string' ? body.statusAfterSuccess : 'INDEXED';

    if (!Array.isArray(pages) || pages.length === 0) {
      return NextResponse.json({ error: 'pages must be a non-empty array of page numbers' }, { status: 400 });
    }
    if (pages.some(p => typeof p !== 'number' || p < 1)) {
      return NextResponse.json({ error: 'All page numbers must be positive integers' }, { status: 400 });
    }

    const doc = await prisma.document.findUnique({
      where: { id },
      include: { case: true, filing: true },
    });
    if (!doc) {
      return NextResponse.json({ error: 'Document not found' }, { status: 404 });
    }

    // Save previous status for restoration on error
    previousStatus = doc.status;

    // Set status so home page reflects reindexing (defaults to PROCESSING)
    logger.info(`Starting reindex of ${pages.length} pages for document ${id}`, { pages, processingStatus });
    await prisma.document.update({
      where: { id },
      data: { status: processingStatus },
    });

    // Publish SSE event so UI updates immediately
    try {
      const { publishDocumentEvent } = await import('@/lib/sse-events');
      await publishDocumentEvent({
        type: 'document_status_changed',
        caseId: doc.caseId,
        documentId: id,
        status: processingStatus,
      });
    } catch {}

    // Lazy imports to avoid bundling heavy deps at module level
    const { getConfig } = await import('@/lib/db/config');
    const { PDFParser } = await import('@/lib/ingestion/pdf-parser');
    const { OCREngine, CachedOCREngine } = await import('@/lib/ingestion/ocr-engine');
    const { LangChainTextChunker } = await import('@/lib/ingestion/langchain-text-chunker');
    const { ExhibitExtractor } = await import('@/lib/ingestion/exhibit-extractor');
    const { extractExhibitsForPages } = await import('@/lib/ingestion/repair-exhibits');
    const { recordStatusFromTags } = await import('@/lib/ingestion/draft-detector');
    const { isReportersRecordType } = await import('@/lib/citations/record-citation-input');
    const { speakerTurnsByPage, stampTranscriptLines } = await import('@/lib/ingestion/transcript-stamps');
    const { VectorStore } = await import('@/lib/vector/vector-store');
    const { EmbeddingProvider } = await import('@/lib/ingestion/embedding-provider');
    const { preprocessImage } = await import('@/lib/ingestion/image-preprocessor');

    const config = await getConfig();

    // --- Instantiate embedding provider ---
    // Shared with worker-init via the factory. This used to be a local
    // four-case switch commented "same pattern as worker-init.ts", which
    // stopped being true once worker-init grew the OpenRouter policy arms:
    // an OpenRouter-only install had every repair die on a local Ollama
    // model it was never going to have. See the factory's module header.
    const { createEmbeddingProvider } = await import('@/lib/ingestion/embedding-provider-factory');
    const embeddingProvider = await createEmbeddingProvider(config, 'reindex-pages');

    // --- Extract text for target pages ---
    const pdfParser = new PDFParser();
    // StructuredChunker wrapper matches worker-init's production chunker —
    // a bare LangChainTextChunker here silently drifted re-indexed pages
    // back to legacy chunking (task #13 phase 0c). Pages without blocks
    // delegate wholesale, so this is byte-identical when structure is off.
    const { StructuredChunker } = await import('@/lib/ingestion/structured-chunker');
    const textChunker = new StructuredChunker(new LangChainTextChunker());

    // Instantiate OCR engine based on config, wrapped in cache so
    // exhibit extraction reuses OCR results from the page fallback pass.
    let rawOcrEngine: import('@/lib/ingestion/ocr-engine').IOCREngine;
    if (config.ocrProvider === 'ollama') {
      const { OllamaOCREngine } = await import('@/lib/ingestion/ollama-ocr-engine');
      const ocrHost = config.ocrOllamaHost || config.ollamaHost || 'http://localhost:11434';
      const ocrModel = config.ocrOllamaModel || 'richardyoung/olmocr2:7b-q8';
      rawOcrEngine = new OllamaOCREngine({ host: ocrHost, model: ocrModel, useOrchestrator: !!config.ocrUseOrchestrator, timeoutMs: config.ocrTimeoutMs });
    } else {
      rawOcrEngine = new OCREngine();
    }
    const ocrEngine = new CachedOCREngine(rawOcrEngine);

    let documentLoaded = false;
    try {
      await pdfParser.loadDocument(doc.filePath);
      documentLoaded = true;

      await publishProgress(id, 'text-extraction', `Extracting ${pages.length} target page(s)...`, 5, pages);
      logger.info('Extracting target pages from PDF...');
      // Targeted per-page extraction — the previous whole-document pass cost
      // ~90s per batch on large records just to discard all but N pages.
      // A Reporter's Record is cited by page and line, so read it by line, as a
      // full ingest does. The two type fields can disagree: one of them is enough.
      const isTranscriptDoc = isReportersRecordType(doc.filing?.filingType) || isReportersRecordType(doc.documentType ?? undefined);
      const targetPages = isTranscriptDoc
        ? await pdfParser.extractTextForRRPages(doc.filePath, pages)
        : await pdfParser.extractTextForPages(doc.filePath, pages);
      logger.info(`Extracted text for ${targetPages.length} target pages`);
      // OCR below changes targetPages in place.
      const textLayer = targetPages.map((p) => ({ ...p }));

      // --- OCR fallback for low-density pages ---
      const ocrThreshold = config.ocrThreshold || 50;
      const emptyPages: number[] = [];
      // Pages whose text came from OCR this run — persisted as source='ocr'
      // so crash-resume and readiness scoring see the true provenance
      // (density alone mislabels successful OCR as 'extract').
      const ocrDonePages = new Set<number>();
      // Pages verified blank-by-design (render ok + OCR empty + ink below
      // threshold) — the ONLY pages allowed to persist as source='empty'.
      const blankVerifiedPages = new Set<number>();
      // OCR found no text, but the page is NOT blank — it carries ink. These
      // are image-only pages (photographs, dark scans, handwriting), and they
      // are neither a defect nor blank-by-design. Tracked separately so the
      // repair layer can say which of the two it is instead of reporting
      // "missing, re-embedding is likely to fix them" about a page that is
      // 74% ink and contains no text at all.
      const inkedNoTextPages = new Set<number>();
      // OCR read the page and the quality gate discarded its output. This is
      // an OCR problem, never a fact about the page, and it must not be
      // confused with "no text here" — doing so labelled dense tax-form
      // pages "image-only" while the model was returning 11k-32k characters
      // of correct text before degenerating into a repetition loop.
      const ocrRejectedPages = new Set<number>();
      // OCR of the page drawing failed or was refused, so a stamp is not the page.
      const drawingUnread = new Set<number>();

      const preprocessSettings = {
        upscale: config.ocrUpscale,
        minWidth: config.ocrMinWidth,
        minDpi: config.ocrMinDpi,
        grayscale: config.ocrGrayscale,
        normalize: config.ocrNormalize,
        clahe: config.ocrClahe,
        claheClipLimit: config.ocrClaheClipLimit,
        sharpen: config.ocrSharpen,
        sharpenSigma: config.ocrSharpenSigma,
        resize: config.ocrResize,
        maxWidth: config.ocrMaxWidth,
        pngCompressionLevel: config.ocrPngCompression,
      };

      let pageIdx = 0;
      for (const page of targetPages) {
        pageIdx++;
        const progressDetail = overall
          ? `Re-OCR page ${page.pageNumber} (${overall.done + pageIdx}/${overall.total} overall)`
          : `Re-OCR page ${page.pageNumber} (${pageIdx}/${targetPages.length})`;
        const progressPct = overall
          ? 10 + ((overall.done + pageIdx) / Math.max(1, overall.total)) * 60
          : 10 + (pageIdx / targetPages.length) * 60;
        await publishProgress(id, 'ocr-fallback', progressDetail, progressPct, pages);
        logger.info(`Page ${page.pageNumber}: density=${page.textDensity}, threshold=${ocrThreshold}${forceOcr ? ' (forceOcr)' : ''}`);

        if (forceOcr || page.textDensity < ocrThreshold) {
          let ocrSuccess = false;
          // What the page has now. Under forceOcr the text layer is garbage.
          let reading: OCRResult = { text: forceOcr ? '' : page.text, confidence: 0 };

          // Phase 1: Try embedded image OCR (standard path)
          const hasImages = await pdfParser.pageHasImages(doc.filePath, page.pageNumber);
          if (hasImages) {
            logger.info(`Page ${page.pageNumber}: OCR needed (density ${page.textDensity} < threshold ${ocrThreshold})`);
            const candidate = await pdfParser.getOcrCandidateImage(doc.filePath, page.pageNumber);
            if (candidate) {
              let ocrBuffer = candidate.buffer;
              try {
                ocrBuffer = await preprocessImage(candidate.buffer, preprocessSettings);
                logger.info(`Page ${page.pageNumber}: preprocessed candidate image (${candidate.buffer.length} → ${ocrBuffer.length} bytes)`);
              } catch (err) {
                logger.warn(`Page ${page.pageNumber}: preprocessing failed, using raw image`, {
                  error: err instanceof Error ? err.message : String(err),
                });
              }

              const ocrResult = await ocrEngine.recognizeImage(ocrBuffer);
              if (ocrResult.text && ocrResult.text.trim().length > 0) {
                reading = ocrResult;
                page.text = ocrResult.text;
                page.textDensity = ocrResult.text.length;
                page.renderFailed = false;
                ocrDonePages.add(page.pageNumber);
                ocrSuccess = ocrResult.text.trim().length >= MIN_OCR_TEXT_LENGTH && !ocrResult.truncated;
                logger.info(`Page ${page.pageNumber}: OCR complete via candidate image, density=${page.textDensity}`);
              } else {
                if (ocrResult.rejected) {
                  ocrRejectedPages.add(page.pageNumber);
                  logger.warn(
                    `Page ${page.pageNumber}: candidate image OCR output REJECTED by the quality gate `
                    + `(${(ocrResult.rejectionReasons ?? []).join(', ')}) — discarded ${ocrResult.rejectedTextLength ?? 0} chars. `
                    + `The page has text; OCR could not return it cleanly.`,
                  );
                } else {
                  logger.info(`Page ${page.pageNumber}: candidate image OCR returned no text`);
                }
              }
            } else {
              logger.info(`Page ${page.pageNumber}: has images but no suitable OCR candidate (below size thresholds)`);
            }
          } else {
            logger.info(`Page ${page.pageNumber}: no embedded images detected`);
          }

          // Phase 2: render the entire page to image and OCR it, always. The text
          // of one picture can look complete and still miss most of the page: the
          // page has more pictures, text as vector paths, or OCR skipped lines.
          // The better of the two readings stays.
          {
            logger.info(`Page ${page.pageNumber}: reading the full-page render`);
            try {
              const { renderPage } = await import('@/lib/pdf-page-renderer');
              const { withSemaphore } = await import('@/lib/render-semaphore');
              const rendered = await withSemaphore(() => renderPage(doc.filePath, page.pageNumber, 2.0));
              // A placeholder is a white image. OCR can invent text for it.
              if (rendered.placeholder) drawingUnread.add(page.pageNumber);
              if (rendered.placeholder && ocrSuccess) throw new Error('the page could not be drawn');
              logger.info(`Page ${page.pageNumber}: rendered full page (${rendered.width}x${rendered.height}, ${rendered.buffer.length} bytes)`);

              const ocrResult = await readDrawnPage(
                rendered.buffer,
                (image) => preprocessImage(image, preprocessSettings),
                (image) => ocrEngine.recognizeImage(image),
              );
              if (betterReading(reading, ocrResult) === ocrResult) {
                page.text = ocrResult.text;
                page.textDensity = ocrResult.text.length;
                page.renderFailed = false;
                ocrDonePages.add(page.pageNumber);
                ocrSuccess = true;
                logger.info(`Page ${page.pageNumber}: full-page render OCR success, density=${page.textDensity}`);
              } else if (ocrSuccess) {
                logger.info(`Page ${page.pageNumber}: kept the text of the picture, the full-page render gave no more`);
              } else {
                if (ocrResult.rejected) {
                  drawingUnread.add(page.pageNumber);
                  ocrRejectedPages.add(page.pageNumber);
                  logger.warn(
                    `Page ${page.pageNumber}: full-page render OCR output REJECTED by the quality gate `
                    + `(${(ocrResult.rejectionReasons ?? []).join(', ')}) — discarded ${ocrResult.rejectedTextLength ?? 0} chars. `
                    + `The page has text; OCR could not return it cleanly.`,
                  );
                } else {
                  logger.info(`Page ${page.pageNumber}: full-page render OCR returned no text`);
                }
                // Blank-by-design classification: OCR-empty alone is NOT
                // sufficient (unreadable photos/handwriting also OCR empty).
                // Require a faithful (non-placeholder) render with ink
                // coverage below the blank threshold; conflicts → missing.
                if (!rendered.placeholder && page.text.trim().length === 0) {
                  const { checkInkCoverage } = await import('@/lib/ingestion/readiness/blank-page');
                  const ink = await checkInkCoverage(rendered.buffer);
                  if (ink.blank) {
                    blankVerifiedPages.add(page.pageNumber);
                    logger.info(`Page ${page.pageNumber}: verified blank (inkRatio=${ink.inkRatio.toFixed(5)})`);
                  } else if (ocrRejectedPages.has(page.pageNumber)) {
                    // Ink present AND the gate rejected real output: this is
                    // an OCR failure on a text page, NOT an image-only page.
                    logger.warn(
                      `Page ${page.pageNumber}: has ink (inkRatio=${ink.inkRatio.toFixed(5)}) and OCR output was rejected `
                      + `— treating as an OCR failure, not as image-only. Page stays repairable.`,
                    );
                  } else {
                    inkedNoTextPages.add(page.pageNumber);
                    logger.info(`Page ${page.pageNumber}: NOT blank (inkRatio=${ink.inkRatio.toFixed(5)}) — image-only, no extractable text`);
                  }
                }
              }
            } catch (err) {
              drawingUnread.add(page.pageNumber);
              logger.warn(`Page ${page.pageNumber}: full-page render fallback failed`, {
                error: err instanceof Error ? err.message : String(err),
              });
            }
          }

          if (!ocrSuccess && page.text.trim().length === 0) {
            logger.info(`Page ${page.pageNumber}: truly empty after all extraction attempts`);
            emptyPages.push(page.pageNumber);
          }
        }
      }

      // --- Structure parity with the main pipeline (docparse hybrid) ---
      // Without this, reindexed pages carried legacy chunk shapes and a
      // stale Meta View.
      if (config.docparseEnabled) {
        try {
          await publishProgress(id, 'text-extraction', 'Extracting page structure...', 72, pages);
          const { produceStructuredPages } = await import('@/lib/ingestion/structure-producer');
          for (const page of targetPages) {
            page.textFromOcr = ocrDonePages.has(page.pageNumber);
            page.textLayerSuspect = forceOcr;
          }
          const counters = await produceStructuredPages({
            filePath: doc.filePath,
            pages: targetPages,
            ocrThreshold,
            ocrEngine,
            transcriptDoc: isTranscriptDoc,
          });
          logger.info('Reindex structure counters', counters as any);
        } catch (err) {
          logger.warn('Reindex structure stage failed (non-fatal)', {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // --- Exhibit extraction for target pages ---
      // Before the PageCache update, because it reads the text layer from there.
      const exhibitExtractor = new ExhibitExtractor('public', pdfParser, ocrEngine);
      exhibitExtractor.filingType = doc.documentType ?? undefined;
      const sacContext: import('@/lib/ingestion/text-chunker').SacContext = {
        caseName: doc.case?.name,
        filingType: doc.documentType || doc.filing?.filingType || undefined,
        documentSummary: doc.documentSummary || undefined,
      };
      let exhibitCount = 0;
      const exhibitChunks: import('@/lib/ingestion/text-chunker').Chunk[] = [];
      const exhibitTexts = new Set<string>(); // `${pageNumber}:${text}`, pages in a range only
      // Images that gave no text this time. Their old rows stay. The start of an
      // image name holds the filing type and the label, which can change, so
      // match on the end: _page{N}_img{M}.png
      const unreadImages: string[] = [];
      try {
        const { exhibits, rangePages } = await extractExhibitsForPages({
          filePath: doc.filePath,
          caseId: doc.caseId,
          documentId: id,
          // Under forceOcr the text layer is garbage: use the new text.
          requested: forceOcr ? targetPages : textLayer,
          loadCachedPages: () => prisma.pageCache.findMany({
            where: { documentId: id },
            select: { pageNumber: true, text: true, textDensity: true, source: true },
          }),
          pdfParser,
          extractor: exhibitExtractor,
          preprocessSettings,
        });
        exhibitCount = exhibits.length;
        for (const exhibit of exhibits) {
          if (exhibit.extractedText && exhibit.extractedText.trim().length > 0) {
            const chunks = await textChunker.chunkExhibitText(
              exhibit.extractedText,
              {
                pageNumber: exhibit.pageNumber,
                imagePath: exhibit.imagePath,
                ocrText: exhibit.extractedText,
                documentId: id,
                caseId: doc.caseId,
              },
              sacContext,
            );
            exhibitChunks.push(...chunks);
            if (chunks.length > 0 && rangePages.has(exhibit.pageNumber)) exhibitTexts.add(`${exhibit.pageNumber}:${exhibit.extractedText.trim()}`);
          } else if (exhibit.ocrOutcome?.outcome !== 'skipped') {
            unreadImages.push(exhibit.imagePath.slice(exhibit.imagePath.lastIndexOf('_page')));
          }
        }
      } catch (err) {
        // The old exhibit rows stay, see deleteByPages below.
        logger.warn('Exhibit extraction failed, keeping the old exhibit rows', {
          error: err instanceof Error ? err.message : String(err),
        });
      }

      const vectorStore = new VectorStore({
        dbPath: lancedbPath(),
        tableName: process.env.LANCEDB_TABLE || 'chunks',
      });
      await vectorStore.initialize();

      // This run read no text on these pages, they are not blank, and the index
      // already has text for them. The reading failed, so the old text stays.
      // Under forceOcr the text layer may be garbage, so it does not count as read.
      // Neither does a stamp that OCR read in a picture, when it could not read the page.
      const stampOnly = targetPages.filter((p) => drawingUnread.has(p.pageNumber)
        && ocrDonePages.has(p.pageNumber) && p.text.trim().length < MIN_OCR_TEXT_LENGTH)
        .map((p) => p.pageNumber);
      const notRead = [...new Set([...(forceOcr ? pages.filter((n) => !ocrDonePages.has(n)) : emptyPages), ...stampOnly])];
      const unread = notRead.filter((n) => !blankVerifiedPages.has(n)
        && !exhibitChunks.some((c) => c.metadata.pageNumber === n));
      const keptOldPages = new Set(unread.length > 0
        ? await vectorStore.chunkPages({ documentId: id, pages: unread })
        : []);
      if (keptOldPages.size > 0) {
        logger.warn(`No text read on pages [${[...keptOldPages].join(', ')}] — keeping their old rows`);
      }

      // --- Update PageCache for processed pages ---
      // source='empty' is reserved for ink-verified blanks; an OCR-empty page
      // that failed the ink check (or never got a faithful render) stays a
      // gap ('extract' with empty text) so it keeps drawing attention.
      for (const page of targetPages) {
        if (keptOldPages.has(page.pageNumber)) continue;
        const isEmpty = blankVerifiedPages.has(page.pageNumber);
        // Genuinely image-only: ink on the page AND OCR truly returned
        // nothing. Deliberately reads the set AFTER the ocrRejectedPages
        // exclusion — a page whose OCR output was merely discarded by the
        // quality gate must never be persisted as image-only, because that
        // makes the misclassification durable and stops the page being
        // re-examined. That is precisely how page 145 of an RR volume became
        // permanently unindexed under the previous classifier, before a retry
        // indexed it at density 654.
        const isImageOnly = !isEmpty
          && inkedNoTextPages.has(page.pageNumber)
          && !ocrRejectedPages.has(page.pageNumber);
        // Empty-text pages that aren't verified blanks are gaps with
        // 'extract' provenance — never claim OCR produced nothing when OCR
        // simply failed to read the page.
        const source = isEmpty
          ? 'empty'
          : isImageOnly
          ? 'image-only'
          : ocrDonePages.has(page.pageNumber)
            ? 'ocr'
            : page.text.trim().length === 0
              ? 'extract'
              : page.textDensity >= ocrThreshold
                ? 'extract'
                : 'ocr';
        // Persist structure alongside text (same shape as the pipeline's
        // structure stage) so Meta View reflects the reindexed content.
        const structured = page.blocks && page.blocks.length > 0
          ? {
              structuredJson: JSON.stringify({
                pageNumber: page.pageNumber,
                producer: page.structureOnly ? 'rr' : page.blocks.some((b: any) => b.bbox !== null) ? 'pdf' : 'ocr',
                pageWidth: (page as any).pageWidth,
                pageHeight: (page as any).pageHeight,
                blocks: page.blocks,
              }),
              parseMethod: 'docparse',
            }
          : {};
        try {
          await (prisma as any).pageCache.upsert({
            where: { documentId_pageNumber: { documentId: id, pageNumber: page.pageNumber } },
            create: { documentId: id, pageNumber: page.pageNumber, text: page.text, textDensity: page.textDensity, source, ...structured },
            update: { text: page.text, textDensity: page.textDensity, source, ...structured },
          });
        } catch {
          // Non-critical — continue
        }
      }

      // --- Chunk target pages (exclude empty pages) ---
      const nonEmptyPages = targetPages.filter(p => !emptyPages.includes(p.pageNumber) && !keptOldPages.has(p.pageNumber));
      // Page OCR and the exhibit step can read the same image. A full ingest skips
      // page OCR on a page in an exhibit or motion range when the exhibit step
      // returned text. So there the page row gets the text layer. Other pages keep
      // both rows, as in a full ingest. Under forceOcr the text layer is garbage,
      // so the page keeps its text.
      const inExhibitRow = (p: typeof targetPages[number]) => !forceOcr && ocrDonePages.has(p.pageNumber)
        && exhibitTexts.has(`${p.pageNumber}:${p.text.trim()}`);
      const pagesToChunk = nonEmptyPages
        .map(p => (inExhibitRow(p) ? textLayer.find(l => l.pageNumber === p.pageNumber)! : p))
        .filter(p => p.text.trim().length > 0);
      const pageChunks = await textChunker.chunkPages(pagesToChunk, id, doc.caseId, sacContext);
      const allChunks = [...pageChunks, ...exhibitChunks];
      logger.info(`Chunking: ${nonEmptyPages.length} non-empty pages → ${pageChunks.length} page chunks, ${exhibitChunks.length} exhibit chunks`);

      // --- Enrich chunks with filing metadata (same as ingestion-pipeline.ts:681-694) ---
      const recordStatus = recordStatusFromTags(doc.tags);
      const speakerTurns = speakerTurnsByPage(targetPages);
      for (const chunk of allChunks) {
        chunk.metadata.recordStatus = recordStatus;
        chunk.metadata.filingId = doc.filing?.id;
        chunk.metadata.filingType = doc.filing?.filingType || doc.documentType || undefined;
        chunk.metadata.volumeNumber = (doc.filing as any)?.volumeNumber ?? undefined;
        chunk.metadata.caseNumber = doc.case?.caseNumber || undefined;
        chunk.metadata.documentType = doc.documentType || undefined;
        if (isReportersRecordType(chunk.metadata.filingType)) stampTranscriptLines(chunk, speakerTurns);
      }

      // --- Generate embeddings ---
      const batchSize = config.embeddingBatchSize || 50;
      // Generous: a cold cloud model or a large batch can legitimately take
      // minutes. This is a stuck-detector, not a latency budget.
      const embedTimeoutMs = Number(process.env.REINDEX_EMBED_TIMEOUT_MS) || 10 * 60_000;
      const embeddedChunks: import('@/lib/ingestion/embedding-provider').EmbeddedChunk[] = [];
      await publishProgress(id, 'embedding-generation', `Embedding ${allChunks.length} chunks...`, 78, pages);
      logger.info(`Generating embeddings for ${allChunks.length} chunks (batch size ${batchSize})`);

      for (let i = 0; i < allChunks.length; i += batchSize) {
        const batch = allChunks.slice(i, i + batchSize);
        const texts = batch.map(c => c.text);
        // A bare `await embed()` here left documents in FIXING_PARTIAL
        // forever. The outer catch DOES restore the previous status, but a
        // hung embedding host never throws, so it never ran: the badge said
        // "Repairing…" indefinitely and the only way out was a manual DB
        // edit. A deadline converts the hang into the error path that
        // already exists.
        const embeddings = await withEmbedDeadline(
          embeddingProvider.embed(texts),
          embedTimeoutMs,
          `batch ${i / batchSize + 1} of ${Math.ceil(allChunks.length / batchSize)} (${texts.length} chunks)`,
        );
        for (let j = 0; j < batch.length; j++) {
          embeddedChunks.push({
            text: batch[j].text,
            embedding: embeddings[j],
            metadata: batch[j].metadata,
          });
        }
      }

      // --- Delete old chunks for these pages, then insert new ones ---
      // Chunking produced nothing from pages that DO have text. Deleting the
      // existing vectors here and reporting success was the worst of both:
      // the repair destroyed whatever coverage the pages had, then told the
      // operator it had worked. Observed as:
      //   Chunking: 9 non-empty pages → 0 page chunks
      //   Generating embeddings for 0 chunks
      //   Clearing old vectors for pages [11, 12, 15, …]
      //   Reindex complete: 9 pages, 0 chunks
      // Fail loudly instead, and leave the vectors alone.
      if (embeddedChunks.length === 0 && nonEmptyPages.length > 0) {
        throw new Error(
          `Chunking produced 0 chunks from ${nonEmptyPages.length} page(s) with text `
          + `(pages ${pages.join(', ')}). Existing vectors left untouched. `
          + `This is a chunker gap, not an embedding failure — re-running the repair will not help.`,
        );
      }

      await publishProgress(id, 'vector-indexing', `Reindexing ${embeddedChunks.length} vectors...`, 90, pages);
      const pagesToClear = pages.filter((p) => !keptOldPages.has(p));
      logger.info(`Clearing old vectors for pages [${pagesToClear.join(', ')}]`);
      const newExhibitPages = new Set(exhibitChunks.map((c) => c.metadata.pageNumber));
      await vectorStore.deleteByPages(id, pagesToClear, {
        pages: pagesToClear.filter((p) => !newExhibitPages.has(p)),
        pathEndings: unreadImages,
      });

      if (embeddedChunks.length > 0) {
        await vectorStore.insertChunks(embeddedChunks);
        logger.info(`Inserted ${embeddedChunks.length} new vectors`);
      }
      scheduleIndexUpdate();

      try {
        const { refreshPageScores } = await import('@/lib/ingestion/readiness/refresh-page-scores');
        await refreshPageScores({ database: prisma as any, store: vectorStore, documentId: id, pages });
      } catch (err) {
        logger.warn('Page scores were not refreshed (non-fatal)', {
          error: err instanceof Error ? err.message : String(err),
        });
      }

      // Cleanup
      await ocrEngine.terminate();
      await exhibitExtractor.terminate();
      textChunker.dispose();

      // Restore status (defaults to INDEXED)
      await prisma.document.update({
        where: { id },
        data: { status: statusAfterSuccess },
      });

      // Publish SSE event for status restoration
      try {
        const { publishDocumentEvent } = await import('@/lib/sse-events');
        await publishDocumentEvent({
          type: 'document_status_changed',
          caseId: doc.caseId,
          documentId: id,
          status: statusAfterSuccess,
        });
      } catch {}

      await clearProgress(id);
      logger.info(`Reindex complete: ${targetPages.length} pages, ${embeddedChunks.length} chunks, ${ocrDonePages.size} OCR, ${emptyPages.length} empty`);

      return NextResponse.json({
        success: true,
        pagesProcessed: targetPages.length,
        chunksCreated: embeddedChunks.length,
        ocrPages: ocrDonePages.size,
        exhibitCount,
        emptyPages,
        // Subset of emptyPages whose old rows were kept.
        keptOldPages: [...keptOldPages],
        // Subset of emptyPages that carry ink AND whose OCR genuinely
        // returned nothing: image-only pages.
        inkedNoTextPages: [...inkedNoTextPages].filter((n) => !ocrRejectedPages.has(n)),
        // Pages whose OCR output the quality gate discarded. An OCR problem,
        // so these must stay repairable rather than being written off.
        ocrRejectedPages: [...ocrRejectedPages],
      });
    } finally {
      if (documentLoaded) {
        try { await pdfParser.releaseDocument(doc.filePath); } catch {}
      }
    }
  } catch (error) {
    logger.error('Reindex failed', error);
    await clearProgress(id);

    // Restore previous status on failure
    if (previousStatus) {
      try {
        await prisma.document.update({
          where: { id },
          data: { status: previousStatus },
        });
        const { publishDocumentEvent } = await import('@/lib/sse-events');
        await publishDocumentEvent({
          type: 'document_status_changed',
          caseId: (await prisma.document.findUnique({ where: { id }, select: { caseId: true } }))?.caseId || '',
          documentId: id,
          status: previousStatus,
        });
      } catch {}
    }

    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to reindex pages' },
      { status: 500 }
    );
  }
}
