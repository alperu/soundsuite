/**
 * @jest-environment node
 *
 * Page OCR in the pipeline: which pages get it, the second try on a full-page
 * render, and the outcome of each page (docs/tasks/94, 97). All text is invented.
 */

const recognizeImage = jest.fn();
const extractExhibits = jest.fn();
const renderPage = jest.fn();

jest.mock('fs/promises', () => ({ stat: jest.fn().mockResolvedValue({ size: 1000 }) }));
jest.mock('../../redis', () => ({ getRedis: jest.fn(), isRedisAvailable: jest.fn().mockResolvedValue(false) }));
jest.mock('../../db/config', () => ({ getConfig: jest.fn().mockResolvedValue({ docparseEnabled: false }) }));
jest.mock('../../pdf-page-renderer', () => ({ renderPage }));
jest.mock('../../render-semaphore', () => ({ withSemaphore: (fn: () => unknown) => fn() }));
jest.mock('../poppler-images', () => ({
  isPopplerAvailable: jest.fn().mockResolvedValue(true), listPdfImages: jest.fn().mockResolvedValue([]), filterWorthyImages: jest.fn().mockReturnValue([]),
}));
jest.mock('../toc-parser', () => ({ extractMotionSections: jest.fn().mockResolvedValue([]) }));
jest.mock('../annotation-extractor', () => ({ extractAnnotationsForDocument: jest.fn().mockResolvedValue(new Map()), buildAnnotationMarkers: jest.fn() }));
jest.mock('../image-preprocessor', () => ({ preprocessImage: jest.fn(async (b: Buffer) => b), clearDocumentExhibits: jest.fn() }));
jest.mock('../exhibit-extractor', () => ({
  ExhibitExtractor: jest.fn().mockImplementation(() => ({ extractExhibits, terminate: jest.fn() })),
  // Pages 2 to 5 are Exhibit A.
  detectExhibitBoundaries: jest.fn().mockReturnValue([{ label: 'Exhibit A', startPage: 2, endPage: 5 }]),
  isPageInExhibitRange: jest.fn(),
}));

import { IngestionPipeline } from '../ingestion-pipeline';
import { outcomeOf } from '../ocr-outcome';
import type { PageText } from '../pdf-parser';

const LONG = 'The tenant returned the garage key and the two spare keys. '.repeat(4);
const IMAGE = Buffer.from('image');
const RENDER = Buffer.from('render');
const textPage = (pageNumber: number): PageText => ({ pageNumber, text: LONG, textDensity: LONG.length });
const scan = (pageNumber: number): PageText => ({ pageNumber, text: '', textDensity: 0 });
const exhibit = (pageNumber: number, extractedText: string, outcome: string) => ({
  pageNumber, imagePath: `/x_page${pageNumber}.png`, extractedText, ocrOutcome: { outcome, textLength: extractedText.length },
});
const rejected = { text: '', confidence: 0, rejected: true, rejectionReasons: ['repetition-loop'], rejectedTextLength: 9000 };

async function ingest(pages: PageText[], exhibits: ReturnType<typeof exhibit>[] = [], candidate: object = {}) {
  extractExhibits.mockResolvedValue({ exhibits, totalCount: exhibits.length, ocrFailedCount: 0 });
  const row = { id: 'd', caseId: 'c', case: { id: 'c', name: 'Case' }, filePath: '/x.pdf', fileName: 'x.pdf', status: 'QUEUED' };
  const model = () => new Proxy({} as Record<string, jest.Mock>, {
    get: (t, k: string) => (t[k] ??= jest.fn().mockResolvedValue(k === 'findMany' ? [] : k.startsWith('find') ? null : {})),
  });
  const db: Record<string, unknown> = { document: { findUnique: jest.fn().mockResolvedValue(row), update: jest.fn().mockResolvedValue(row) } };
  const database = new Proxy(db, { get: (t, k: string) => (t[k] ??= model()) });
  const chunkPages = jest.fn().mockResolvedValue([]);
  const pipeline = new IngestionPipeline(
    {
      extractText: jest.fn().mockResolvedValue(pages), loadDocument: jest.fn(), releaseDocument: jest.fn(),
      getPageCount: jest.fn().mockResolvedValue(10),
      pageHasImages: jest.fn().mockResolvedValue(true),
      getOcrCandidateImage: jest.fn().mockResolvedValue({ buffer: IMAGE, imageIndex: 0, ...candidate }),
    } as never,
    { recognizeImage, terminate: jest.fn() } as never,
    { chunkPages, chunkExhibitText: jest.fn().mockResolvedValue([]) } as never,
    { embed: jest.fn(), getDimensions: () => 3, getModelName: () => 'm', getAvailableModels: () => ['m'] } as never,
    { insertChunks: jest.fn(), deleteByDocument: jest.fn(), initialize: jest.fn() } as never,
    database as never,
    { readinessEnabled: false },
    () => ({ recognizeImage, terminate: jest.fn() }) as never,
  );
  const result = await pipeline.processDocument('d', '/x.pdf');
  const text = Object.fromEntries(((chunkPages.mock.calls[0]?.[0] ?? []) as PageText[]).map(p => [p.pageNumber, p.text]));
  return { result, text };
}
const inputs = () => recognizeImage.mock.calls.map(([b]) => (b as Buffer).toString());

/** Real words have no digits: aa, ba, ca ... */
const nth = (i: number) => String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26));

describe('page OCR', () => {
  beforeEach(() => {
    recognizeImage.mockReset().mockResolvedValue({ text: LONG, confidence: 90 });
    renderPage.mockReset().mockResolvedValue({ buffer: RENDER, placeholder: false });
  });

  it('runs on an exhibit page where the extractor returned no text', async () => {
    const { result, text } = await ingest([textPage(1), scan(3), scan(4)], [exhibit(3, 'photo of a receipt', 'ok')]);

    expect(result.success).toBe(true);
    expect(text[4]).toBe(LONG);
    // The extractor returned text for page 3.
    expect(text[3]).toBe('');
    expect(inputs()).toEqual(['image']);
    expect(result.ocrOutcomes?.pages).toEqual({ ok: 1, skipped: 1 });
  });

  it('does not send an image again that the extractor tried without a result', async () => {
    const { text } = await ingest([textPage(1), scan(3)], [exhibit(3, '', 'rejected')]);
    expect(inputs()).toEqual(['render']);
    expect(text[3]).toBe(LONG);
  });

  it('does not fail the document when OCR fails on an exhibit page', async () => {
    recognizeImage.mockRejectedValue(new Error('server down'));
    const { result } = await ingest([textPage(1), scan(4)]);
    expect(result.success).toBe(true);
    expect(result.ocrOutcomes?.pages).toEqual({ failed: 1 });
  });

  it('still fails the document when OCR fails on another page', async () => {
    recognizeImage.mockRejectedValue(new Error('server down'));
    const { result } = await ingest([textPage(1), scan(7)]);
    expect(result.success).toBe(false);
    expect(result.failedStage).toBe('ocr-fallback');
  });

  it.each([['empty', { text: '', confidence: 0 }], ['rejected', rejected], ['a few words', { text: 'Stamp 4', confidence: 90 }]])('draws the full page once when image OCR is %s', async (_n, first) => {
    recognizeImage.mockResolvedValueOnce(first);
    const { result, text } = await ingest([textPage(1), scan(7)]);
    expect(inputs()).toEqual(['image', 'render']);
    expect(text[7]).toBe(LONG);
    expect(result.ocrFallbackPages).toBe(1);
  });

  const MORE = Array.from({ length: 40 }, (_, i) => `Item${nth(i)} garage key${nth(i)}`).join('\n');

  it('draws the page too when it has more pictures, and keeps the fuller text', async () => {
    recognizeImage.mockImplementation(async (b: Buffer) => ({ text: b.equals(RENDER) ? MORE : LONG, confidence: 90 }));
    const { result, text } = await ingest([textPage(1), scan(7)], [], { morePictures: true });
    expect(inputs()).toEqual(['image', 'render']);
    expect(text[7]).toBe(MORE);
    expect(result.ocrOutcomes?.pages).toEqual({ ok: 1 });
  });

  it('keeps the text of the picture when the drawing gives no more', async () => {
    recognizeImage.mockImplementation(async (b: Buffer) => ({ text: b.equals(RENDER) ? LONG.toUpperCase() : LONG, confidence: 90 }));
    expect((await ingest([textPage(1), scan(7)], [], { morePictures: true })).text[7]).toBe(LONG);
  });

  it('says so when the drawing of a page with more pictures fails', async () => {
    recognizeImage.mockResolvedValueOnce({ text: LONG, confidence: 90 }).mockRejectedValueOnce(new Error('server down'));
    const { result, text } = await ingest([textPage(1), scan(7)], [], { morePictures: true });
    expect([result.success, text[7]]).toEqual([true, LONG]);
  });

  it('draws the page when the text of the picture is cut', async () => {
    recognizeImage.mockResolvedValueOnce({ text: LONG, confidence: 90, truncated: true }).mockResolvedValue({ text: MORE, confidence: 90 });
    expect((await ingest([textPage(1), scan(7)])).text[7]).toBe(MORE);
  });

  it('tries the full page only once, and says the page was rejected', async () => {
    recognizeImage.mockResolvedValue(rejected);
    const { result, text } = await ingest([textPage(1), scan(7)]);
    expect(inputs()).toEqual(['image', 'render']);
    expect(text[7]).toBe('');
    expect(result.success).toBe(true);
    expect(result.ocrOutcomes?.pages).toEqual({ rejected: 1 });
  });

  it('sends an image that several pages share once, also when OCR rejects it', async () => {
    recognizeImage.mockResolvedValue(rejected);
    const { result } = await ingest([textPage(1), scan(6), scan(7), scan(8), scan(9)]);
    expect(inputs().filter(i => i === 'image')).toHaveLength(1);
    expect(inputs().filter(i => i === 'render')).toHaveLength(4);
    expect(result.ocrOutcomes?.pages).toEqual({ rejected: 4 });
  });

  it('does not fail the document when only the second try fails', async () => {
    recognizeImage.mockResolvedValueOnce({ text: '', confidence: 0 }).mockRejectedValueOnce(new Error('server down'));
    const { result } = await ingest([textPage(1), scan(7)]);
    expect(result.success).toBe(true);
    expect(result.ocrOutcomes?.pages).toEqual({ empty: 1 });
  });

  it('records short text, and drops it as before', async () => {
    recognizeImage.mockResolvedValue({ text: 'x'.repeat(60), confidence: 90 });
    const { result, text } = await ingest([textPage(1), scan(7)]);
    expect(result.ocrOutcomes?.pages).toEqual({ short: 1 });
    expect(text[7]).toBe('');
    // A short text can be a stamp on a full page, so the page is drawn once.
    expect(inputs()).toEqual(['image', 'render']);
  });

  it('records text that the quality gate cut, with both lengths', async () => {
    recognizeImage.mockResolvedValue({ text: LONG, confidence: 90, salvaged: true, salvagedFromLength: 5000, rejectionReasons: ['repetition-loop'] });
    const { result, text } = await ingest([textPage(1), scan(7)]);
    expect(result.ocrOutcomes?.pages).toEqual({ salvaged: 1 });
    expect(text[7]).toBe(LONG);
    expect(outcomeOf({ text: 'abc ', confidence: 1, salvaged: true, salvagedFromLength: 5000 })).toEqual({
      outcome: 'salvaged', reasons: [], textLength: 3, fullLength: 5000,
    });
  });
});
