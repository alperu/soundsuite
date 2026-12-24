/**
 * @jest-environment node
 *
 * A page repair keeps the exhibit rows and the draft mark
 * (docs/tasks/52-partial-index-repair.md, amendment of 2026-12-24).
 * The route, the extractor, the chunker and the vector store are real. The PDF,
 * the OCR engine and the database are not. All text is invented.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mockDbPath = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-exhibit-'));
const mockOcr = jest.fn();
const mockParser = {
  loadDocument: jest.fn(), releaseDocument: jest.fn(), getPageCount: jest.fn(),
  extractText: jest.fn(), extractTextForPages: jest.fn(), pageHasImages: jest.fn(),
  getOcrCandidateImage: jest.fn(), extractImages: jest.fn(), extractImagesForPages: jest.fn(),
};
const mockPrisma = {
  document: { findUnique: jest.fn(), update: jest.fn() },
  pageCache: { upsert: jest.fn(), findMany: jest.fn() },
};

jest.mock('@/lib/db/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/redis', () => ({ getRedis: jest.fn(), isRedisAvailable: jest.fn().mockResolvedValue(false) }));
jest.mock('@/lib/sse-events', () => ({ publishDocumentEvent: jest.fn() }));
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => mockDbPath }));
jest.mock('@/lib/db/config', () => ({ getConfig: jest.fn().mockResolvedValue({ docparseEnabled: false, ocrThreshold: 50 }) }));
jest.mock('@/lib/ingestion/pdf-parser', () => ({ PDFParser: jest.fn(() => mockParser) }));
jest.mock('@/lib/ingestion/ocr-engine', () => ({
  OCREngine: jest.fn(), CachedOCREngine: jest.fn(() => ({ recognizeImage: mockOcr, terminate: jest.fn() })),
}));
jest.mock('@/lib/ingestion/image-preprocessor', () => ({
  preprocessImage: jest.fn(async (b: Buffer) => b),
  buildImageFilename: jest.requireActual('@/lib/ingestion/image-preprocessor').buildImageFilename,
}));
jest.mock('@/lib/ingestion/embedding-provider-factory', () => ({
  createEmbeddingProvider: jest.fn().mockResolvedValue({ embed: async (t: string[]) => t.map(() => [1, 0, 0]) }),
}));
jest.mock('@/lib/ingestion/poppler-images', () => ({
  isPopplerAvailable: jest.fn().mockResolvedValue(true), listPdfImages: jest.fn().mockResolvedValue([]), filterWorthyImages: jest.fn(() => []),
}));
jest.mock('@/lib/ingestion/toc-parser', () => ({ extractMotionSections: jest.fn().mockResolvedValue([]) }));
jest.mock('fs/promises', () => ({ ...jest.requireActual('fs/promises'), mkdir: jest.fn(), writeFile: jest.fn() }));

import { NextRequest } from 'next/server';
import { connect } from '@lancedb/lancedb';
import { VectorStore } from '@/lib/vector/vector-store';
import { POST } from '../route';

const BODY = 'The landlord wrote that the garage key was never returned by the tenant. ';
// Exhibit A starts on page 2. Pages 3 to 5 are photos in it.
const LAYER: Record<number, string> = {
  1: BODY.repeat(3), 2: 'EXHIBIT A', 3: 'Copy 3', 4: 'Copy 4', 5: 'Copy 5', 6: `EXHIBIT B\n${BODY.repeat(3)}`,
};
const pageOf = (n: number) => ({ pageNumber: n, text: LAYER[n], textDensity: LAYER[n].trim().length });
const photo = (n: number) => ({ pageNumber: n, imageIndex: 0, buffer: Buffer.alloc(6_000, n), width: 800, height: 600 });

interface Row { page: number; exhibit: boolean; status: string; text: string }
async function rows(): Promise<Row[]> {
  const table = await (await connect(mockDbPath)).openTable('chunks');
  return (await table.query().toArray())
    .map(r => ({ page: r.page_number, exhibit: r.is_exhibit, status: r.record_status, text: r.text }))
    .sort((a, b) => a.page - b.page);
}
const repair = async (pages: number[], options: { forceOcr?: boolean } = {}) => {
  const response = await POST(
    new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ pages, ...options }) }),
    { params: Promise.resolve({ id: 'd' }) },
  );
  expect(response.status).toBe(200);
  return response.json();
};

describe('page repair in an exhibit of a draft document', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    fs.rmSync(mockDbPath, { recursive: true, force: true });
    mockPrisma.document.findUnique.mockResolvedValue({
      id: 'd', caseId: 'c', filePath: '/x.pdf', status: 'INDEXED', documentType: 'motion', filing: null,
      case: { id: 'c', name: 'Doe v. Roe' }, documentSummary: 'A dispute about a garage key.', tags: { recordStatus: 'draft' },
    });
    mockPrisma.pageCache.findMany.mockResolvedValue([]);
    mockParser.getPageCount.mockResolvedValue(6);
    mockParser.extractText.mockImplementation(async () => Object.keys(LAYER).map(n => pageOf(Number(n))));
    mockParser.extractTextForPages.mockImplementation(async (_f: string, pages: number[]) => pages.map(pageOf));
    mockParser.pageHasImages.mockImplementation(async (_f: string, n: number) => n >= 3 && n <= 5);
    mockParser.getOcrCandidateImage.mockResolvedValue(null);
    mockParser.extractImages.mockResolvedValue([3, 4, 5].map(photo));
    mockParser.extractImagesForPages.mockImplementation(async (_f: string, pages: Set<number>) => [3, 4, 5].filter(n => pages.has(n)).map(photo));
    mockOcr.mockImplementation(async (b: Buffer) => ({ text: `Photo ${b[0]} shows a key on a table.`, confidence: 90 }));

    const store = new VectorStore({ dbPath: mockDbPath, tableName: 'chunks' });
    await store.initialize();
    const row = (pageNumber: number, isExhibit: boolean, text: string) => ({
      text, embedding: [1, 0, 0],
      metadata: { documentId: 'd', caseId: 'c', pageNumber, chunkIndex: 0, isExhibit, exhibitPath: isExhibit ? `/p${pageNumber}.png` : undefined, recordStatus: 'draft' as const },
    });
    await store.insertChunks([
      row(1, false, 'old body 1'), row(4, false, 'old body 4'), row(6, false, 'old body 6'),
      row(3, true, 'old photo 3'), row(4, true, 'old photo 4'), row(5, true, 'old photo 5'),
    ]);
    await store.close();
  });
  afterAll(() => fs.rmSync(mockDbPath, { recursive: true, force: true }));

  it('keeps the exhibit text, gives other pages no rows, and marks new rows as draft', async () => {
    await repair([4]);
    const after = await rows();

    expect(after.filter(r => r.page === 4 && r.exhibit).map(r => r.text)).toEqual([expect.stringContaining('Photo 4 shows a key')]);
    expect(after.filter(r => r.page === 4 && !r.exhibit).map(r => r.text)).toEqual([expect.stringContaining('Copy 4')]);
    expect(after.filter(r => r.page !== 4).map(r => r.text)).toEqual(['old body 1', 'old photo 3', 'old photo 5', 'old body 6']);
    expect(after.map(r => r.status)).toEqual(after.map(() => 'draft'));
    for (const r of after.filter(r => r.page === 4)) expect(r.text).toContain('A dispute about a garage key.');
  });

  it('keeps the old exhibit row when the repair reads no exhibit text', async () => {
    mockOcr.mockResolvedValue({ text: '', confidence: 0, rejected: true });
    await repair([4]);
    const page4 = (await rows()).filter(r => r.page === 4);
    expect(page4.filter(r => r.exhibit).map(r => r.text)).toEqual(['old photo 4']);
    expect(page4.filter(r => !r.exhibit).map(r => r.text)).toEqual([expect.stringContaining('Copy 4')]);
  });

  it('keeps the old row of one image when OCR fails on it and works on the next image', async () => {
    const second = { ...photo(4), imageIndex: 1, buffer: Buffer.alloc(6_000, 9) };
    mockParser.extractImagesForPages.mockResolvedValue([photo(4), second]);
    await repair([4]);
    // The label of the exhibit changes between the two repairs.
    mockParser.extractText.mockResolvedValue([1, 2, 3, 4, 5, 6].map(n => (n === 2 ? { ...pageOf(2), text: 'EXHIBIT C' } : pageOf(n))));
    mockOcr.mockImplementation(async (b: Buffer) => {
      if (b[0] === 4) throw new Error('server down');
      return { text: 'Second photo, read again.', confidence: 90 };
    });
    await repair([4]);
    expect((await rows()).filter(r => r.page === 4 && r.exhibit).map(r => r.text).sort()).toEqual([
      expect.stringContaining('Photo 4 shows a key'), expect.stringContaining('Second photo, read again.'),
    ]);
  });

  it('indexes the text of the image once when page OCR reads the same image', async () => {
    mockParser.getOcrCandidateImage.mockImplementation(async (_f: string, n: number) => ({ buffer: photo(n).buffer, imageIndex: 0 }));
    await repair([4]);
    const page4 = (await rows()).filter(r => r.page === 4);
    expect(page4.filter(r => r.text.includes('Photo 4 shows a key')).map(r => r.exhibit)).toEqual([true]);
    // The text layer of the page stays searchable, as after a full ingest.
    expect(page4.filter(r => !r.exhibit).map(r => r.text)).toEqual([expect.stringContaining('Copy 4')]);
  });

  it.each([['short', 1], ['long', 12]])('writes one page row and one exhibit row with %s text under forceOcr', async (_n, times) => {
    mockParser.getOcrCandidateImage.mockImplementation(async (_f: string, n: number) => ({ buffer: photo(n).buffer, imageIndex: 0 }));
    mockOcr.mockResolvedValue({ text: 'A key on a table. '.repeat(times).trim(), confidence: 90 });
    await repair([4], { forceOcr: true });
    const page4 = (await rows()).filter(r => r.page === 4);
    expect(page4.map(r => r.exhibit).sort()).toEqual([false, true]);
    for (const r of page4) expect(r.text).toContain('A key on a table.');
  });

  // A full ingest runs page OCR on a scan outside every exhibit, and reads the
  // image as an exhibit too. The page must not lose its page row in a repair.
  it('keeps the page row of a scanned page that is in no exhibit', async () => {
    mockParser.extractText.mockResolvedValue([1, 2, 3, 4, 5, 6].map(n => ({ ...pageOf(1), pageNumber: n })));
    mockParser.extractTextForPages.mockImplementation(async (_f: string, pages: number[]) => pages.map(n => ({ pageNumber: n, text: '', textDensity: 0 })));
    mockParser.getOcrCandidateImage.mockImplementation(async (_f: string, n: number) => ({ buffer: photo(n).buffer, imageIndex: 0 }));
    await repair([4]);
    const page4 = (await rows()).filter(r => r.page === 4);
    expect(page4.filter(r => !r.exhibit).map(r => r.text)).toEqual([expect.stringContaining('Photo 4 shows a key')]);
    expect(page4.filter(r => r.exhibit)).toHaveLength(1);
  });

  it('does not give other pages rows when both ends of an exhibit are repaired', async () => {
    await repair([2, 3, 6]);
    expect((await rows()).filter(r => r.exhibit).map(r => r.page)).toEqual([3, 4, 5]);
  });

  it('does not read the whole document when no page asked for has an image', async () => {
    await repair([1]);
    expect(mockParser.extractText).not.toHaveBeenCalled();
    expect(mockParser.extractImagesForPages).not.toHaveBeenCalled();
    expect((await rows()).filter(r => r.page === 1).map(r => r.text)).toEqual([expect.stringContaining('garage key was never returned')]);
  });
});
