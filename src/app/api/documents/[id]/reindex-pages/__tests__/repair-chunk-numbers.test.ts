/**
 * @jest-environment node
 *
 * After a page repair a quote over a page end is still 'exact'
 * (docs/tasks/52-partial-index-repair.md). The route, the chunker, the vector
 * store and the quote check are real. The PDF, the OCR engine and the database
 * are not. All text is invented.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mockDbPath = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-numbers-'));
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
  OCREngine: jest.fn(), CachedOCREngine: jest.fn(() => ({ recognizeImage: jest.fn(), terminate: jest.fn() })),
}));
jest.mock('@/lib/ingestion/embedding-provider-factory', () => ({
  createEmbeddingProvider: jest.fn().mockResolvedValue({ embed: async (t: string[]) => t.map(() => [1, 0, 0]) }),
}));
jest.mock('@/lib/ingestion/repair-exhibits', () => ({
  extractExhibitsForPages: jest.fn().mockResolvedValue({ exhibits: [], rangePages: new Set() }),
}));

import { NextRequest } from 'next/server';
import { VectorStore } from '@/lib/vector/vector-store';
import { buildDocumentText, compileQuote, findQuote } from '@/lib/mcp/page-text';
import { POST } from '../route';

const WORDS = 'the tenant kept a garage key on the table and the landlord asked for it before the door was closed'.split(' ');
const NAMES = ['', 'amber', 'birch', 'cedar', 'daisy', 'ember'];
const textOf = (page: number) => `The ${NAMES[page]} page starts here. ${Array.from({ length: 30 }, (_, i) =>
  `${WORDS.slice(i % 9).join(' ')} ${NAMES[page]}.`).join(' ')} Here stops the ${NAMES[page]} text`;
const PAGES = [1, 2, 3, 4, 5];
const pageOf = (n: number) => ({ pageNumber: n, text: textOf(n), textDensity: textOf(n).length });
const overEnd = (n: number) => `stops the ${NAMES[n]} text The ${NAMES[n + 1]} page starts`;

let store: VectorStore;
const rows = async () => (await store.scanTextColumn({ filter: { documentId: 'd' }, limit: 1_000 }))
  .sort((a, b) => a.metadata.pageNumber - b.metadata.pageNumber || a.metadata.chunkIndex - b.metadata.chunkIndex);
const kinds = async () => {
  const doc = buildDocumentText(await rows());
  return PAGES.slice(0, -1).map(n => findQuote(doc, compileQuote(overEnd(n))!).map(h => h.kind).join('+') || 'none');
};
const repair = async (pages: number[]) => {
  const response = await POST(
    new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ pages }) }),
    { params: Promise.resolve({ id: 'd' }) },
  );
  expect(response.status).toBe(200);
};
/** An index whose pages have `size` chunks each, so a repair changes the count. */
const insertOld = async (size: number, skip = new Set<number>()) => {
  let next = 0;
  await store.insertChunks(PAGES.flatMap(n => {
    const words = textOf(n).split(' ');
    const each = Math.ceil(words.length / size);
    return Array.from({ length: size }, (_, i) => ({
      text: words.slice(i * each, (i + 1) * each).join(' '), embedding: [1, 0, 0],
      metadata: { documentId: 'd', caseId: 'c', pageNumber: n, chunkIndex: next++, isExhibit: false },
    }));
  }).filter(c => !skip.has(c.metadata.chunkIndex)));
};

describe('chunk numbers after a page repair', () => {
  beforeEach(async () => {
    fs.rmSync(mockDbPath, { recursive: true, force: true });
    mockPrisma.document.findUnique.mockResolvedValue({
      id: 'd', caseId: 'c', filePath: '/x.pdf', status: 'INDEXED', documentType: 'motion', filing: null, case: { id: 'c', name: 'Doe v. Roe' }, tags: {},
    });
    mockPrisma.pageCache.findMany.mockResolvedValue([]);
    mockParser.getPageCount.mockResolvedValue(PAGES.length);
    mockParser.extractText.mockImplementation(async () => PAGES.map(pageOf));
    mockParser.extractTextForPages.mockImplementation(async (_f: string, pages: number[]) => pages.map(pageOf));
    mockParser.pageHasImages.mockResolvedValue(false);
    store = new VectorStore({ dbPath: mockDbPath, tableName: 'chunks' });
    await store.initialize();
  });
  afterEach(() => store.close());
  afterAll(() => fs.rmSync(mockDbPath, { recursive: true, force: true }));

  it.each([[1, [3]], [9, [3]], [1, [1, 4]], [9, [2, 3, 5]]])('joins all pages again (%i old chunks a page, repair of %j)', async (size, pages) => {
    await insertOld(size);
    expect(await kinds()).toEqual(['exact', 'exact', 'exact', 'exact']);
    await repair(pages);
    expect((await rows()).map(r => r.metadata.chunkIndex)).toEqual((await rows()).map((_, i) => i));
    expect(await kinds()).toEqual(['exact', 'exact', 'exact', 'exact']);
  });

  it('joins all pages after two repairs at the same time', async () => {
    await insertOld(9);
    await Promise.all([repair([2]), repair([4])]);
    expect((await rows()).map(r => r.metadata.chunkIndex)).toEqual((await rows()).map((_, i) => i));
    expect(await kinds()).toEqual(['exact', 'exact', 'exact', 'exact']);
  });

  it('does not hide a chunk that was lost on another page', async () => {
    await insertOld(3, new Set([5]));
    await repair([4]);
    expect(await kinds()).toEqual(['exact', 'none', 'exact', 'exact']);
    const doc = buildDocumentText(await rows());
    const before = (await rows()).filter(r => r.metadata.pageNumber === 2).pop()!.text.split(' ').slice(-3).join(' ');
    expect(findQuote(doc, compileQuote(`${before} The cedar page starts`)!).map(h => h.kind)).not.toContain('exact');
  });

  it('changes nothing but the number of the rows on other pages', async () => {
    await insertOld(9);
    const table = async () => (await (await (await import('@lancedb/lancedb')).connect(mockDbPath)).openTable('chunks')).query().toArray();
    const plain = (r: any) => JSON.stringify({ ...r, vector: Array.from(r.vector), chunk_index: 0 });
    const old = (await table()).filter(r => r.page_number !== 2).map(plain).sort();
    await repair([2]);
    expect((await table()).filter(r => r.page_number !== 2).map(plain).sort()).toEqual(old);
  });

  it('writes the text also when the numbers cannot move', async () => {
    await insertOld(9);
    const move = jest.spyOn(VectorStore.prototype as any, 'moveChunkNumbers').mockResolvedValue(false);
    await repair([3]);
    move.mockRestore();
    expect((await rows()).some(r => r.text.includes('Here stops the cedar text'))).toBe(true);
    expect(await kinds()).not.toContain('exact');
  });
});
