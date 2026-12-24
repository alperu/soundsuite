/**
 * The exhibit step of a page repair (docs/tasks/52-partial-index-repair.md).
 *
 * A repair must give a page the exhibit text that a full ingest gives it. So
 * the exhibit ranges, the image list and the choice between repeated images come
 * from the whole document. Only the pages asked for are returned.
 */

import type { PDFParser, PageText } from './pdf-parser';
import { detectExhibitBoundaries, type ExhibitExtractor, type ExhibitMetadata } from './exhibit-extractor';
import { extractMotionSections, type MotionSection } from './toc-parser';
import { filterWorthyImages, isPopplerAvailable, listPdfImages, type PdfImageInfo } from './poppler-images';
import type { ImagePreprocessSettings } from './image-preprocessor';
import { createLogger } from '../logger';

const logger = createLogger('repair-exhibits');

export interface RepairExhibitsOptions {
  filePath: string;
  caseId: string;
  documentId: string;
  /** The pages to repair, with the text the extractor may use for them. */
  requested: PageText[];
  /** PageCache rows of the document. */
  loadCachedPages: () => Promise<{ pageNumber: number; text: string; textDensity: number; source: string | null }[]>;
  pdfParser: PDFParser;
  extractor: ExhibitExtractor;
  preprocessSettings?: ImagePreprocessSettings;
  ocrConcurrency?: number;
}

export interface RepairExhibits {
  /** For the pages asked for. Empty when none of them has an image. */
  exhibits: ExhibitMetadata[];
  /** All pages in an exhibit or motion range. */
  rangePages: Set<number>;
}

export async function extractExhibitsForPages(options: RepairExhibitsOptions): Promise<RepairExhibits> {
  const { filePath, caseId, documentId, requested, pdfParser, extractor } = options;

  const onlyPages = new Set<number>();
  for (const { pageNumber } of requested) {
    if (await pdfParser.pageHasImages(filePath, pageNumber)) onlyPages.add(pageNumber);
  }
  if (onlyPages.size === 0) return { exhibits: [], rangePages: new Set() };

  const pages = await loadTextLayer(options);
  const boundaries = detectExhibitBoundaries(pages);
  let motionSections: MotionSection[] = [];
  try {
    motionSections = await extractMotionSections(filePath, pages, pages.length);
  } catch (error) {
    logger.warn('No motion sections for the repair', { documentId, error: error instanceof Error ? error.message : String(error) });
  }

  let popplerImages: PdfImageInfo[] | undefined;
  let worthyImagePages: Set<number>;
  if (await isPopplerAvailable()) {
    popplerImages = await listPdfImages(filePath);
    worthyImagePages = new Set(filterWorthyImages(popplerImages).map((i) => i.page));
  } else {
    // Same as the pipeline: without poppler, every page with an image counts.
    worthyImagePages = new Set();
    for (const { pageNumber } of pages) {
      if (await pdfParser.pageHasImages(filePath, pageNumber)) worthyImagePages.add(pageNumber);
    }
  }

  const { exhibits } = await extractor.extractExhibits(filePath, caseId, documentId, boundaries, undefined, {
    popplerImages,
    worthyImagePages,
    pages,
    motionSections,
    preprocessSettings: options.preprocessSettings,
    ocrConcurrency: options.ocrConcurrency,
    onlyPages,
  });
  return { exhibits, rangePages: extractor.buildInterestingPages(boundaries, motionSections) };
}

/**
 * The text layer of every page. PageCache has it for the pages that did not need
 * OCR. An OCR row does not: a full ingest looks for exhibit headers before OCR.
 */
async function loadTextLayer({ filePath, requested, loadCachedPages, pdfParser }: RepairExhibitsOptions): Promise<PageText[]> {
  const byPage = new Map<number, PageText>();
  for (const row of await loadCachedPages()) {
    if (row.source === 'extract') byPage.set(row.pageNumber, { pageNumber: row.pageNumber, text: row.text, textDensity: row.textDensity });
  }
  if (byPage.size === 0) {
    for (const page of await pdfParser.extractText(filePath)) byPage.set(page.pageNumber, page);
  }
  for (const page of requested) byPage.set(page.pageNumber, page);

  const total = await pdfParser.getPageCount(filePath);
  const missing = Array.from({ length: total }, (_, i) => i + 1).filter((n) => !byPage.has(n));
  if (missing.length > 0) {
    for (const page of await pdfParser.extractTextForPages(filePath, missing)) byPage.set(page.pageNumber, page);
  }
  return [...byPage.values()].sort((a, b) => a.pageNumber - b.pageNumber);
}
