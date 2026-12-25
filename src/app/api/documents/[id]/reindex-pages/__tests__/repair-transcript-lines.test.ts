/**
 * @jest-environment node
 *
 * A page repair of a Reporter's Record keeps the printed line numbers
 * (docs/tasks/52-partial-index-repair.md). The parser, the structure
 * stage, the chunker, the route and the vector store are real. The PDF library,
 * the OCR engine and the database are not. All text is invented.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-transcript-'));
const mockDbPath = path.join(mockDir, 'db');
const mockOcr = jest.fn();
const mockRender = jest.fn();
const mockCandidate = jest.fn();
const mockPrisma = {
  document: { findUnique: jest.fn(), update: jest.fn() },
  pageCache: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
};

jest.mock('@/lib/db/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/redis', () => ({ getRedis: jest.fn(), isRedisAvailable: jest.fn().mockResolvedValue(false) }));
jest.mock('@/lib/sse-events', () => ({ publishDocumentEvent: jest.fn() }));
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => mockDbPath }));
jest.mock('@/lib/db/config', () => ({ getConfig: jest.fn().mockResolvedValue({ docparseEnabled: true, ocrThreshold: 50 }) }));
jest.mock('@/lib/ingestion/ocr-engine', () => ({
  OCREngine: jest.fn(), CachedOCREngine: jest.fn(() => ({ recognizeImage: mockOcr, terminate: jest.fn() })),
}));
jest.mock('@/lib/ingestion/image-preprocessor', () => ({ preprocessImage: jest.fn(async (b: Buffer) => b) }));
jest.mock('@/lib/ingestion/embedding-provider-factory', () => ({
  createEmbeddingProvider: jest.fn().mockResolvedValue({ embed: async (t: string[]) => t.map(() => [1, 0, 0]) }),
}));
jest.mock('@/lib/ingestion/repair-exhibits', () => ({
  extractExhibitsForPages: jest.fn().mockResolvedValue({ exhibits: [], rangePages: new Set() }),
}));
jest.mock('@/lib/pdf-page-renderer', () => ({ renderPage: mockRender }));

jest.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    promise: Promise.resolve({
      numPages: mockPages.length,
      getPage: async (n: number) => ({
        getTextContent: async () => ({ items: mockPages[n - 1] }), getViewport: () => ({ width: 612, height: 792 }), cleanup: () => {},
      }),
      destroy: async () => {},
    }),
  }),
}));

import { NextRequest } from 'next/server';
import { connect } from '@lancedb/lancedb';
import { PDFParser } from '@/lib/ingestion/pdf-parser';
import { POST } from '../route';

const LINES = [
  'THE COURT: We are on the record.', 'MR. DOE: Ready, Your Honor.', 'MS. ROE: Ready.',
  'THE COURT: Call your first witness.', 'MR. DOE: I call Jane Witness.',
  'Q. Please state your name.', 'A. Jane Witness.', 'Q. Where is the garage key?', 'A. It is on the table.',
  'Q. Who put the key there?', 'A. The tenant put it there.', 'Q. Did you see that?', 'A. Yes, I did see that.',
  'MS. ROE: Objection, leading.', 'THE COURT: Overruled.', 'Q. What did you do next?', 'A. I closed the door.',
  'Q. Did you lock the door?', 'A. No, I did not.', 'Q. Why did you not lock it?', 'A. I had no key.',
  'Q. Did you tell the landlord?', 'A. I told him that night.', 'MR. DOE: Pass the witness.', 'THE COURT: We are in recess.',
];

/** Page 1 is a transcript page with 25 printed lines. Page 2 is a scan with no text. Page 3 has a short label only. */
const at = (str: string, x: number, y: number) => ({ str, transform: [11, 0, 0, 11, x, y], width: str.length * 6.6, height: 11 });
const mockPages = [
  [at('12', 500, 760), ...LINES.flatMap((text, i) => [at(String(i + 1), 60, 720 - i * 26), at(text, 110, 720 - i * 26)])],
  [],
  [at('Exhibit 7', 60, 720)],
];

const FILE = path.join(mockDir, 'volume.pdf');
const setDocument = (documentType: string, filingType: string | null) => mockPrisma.document.findUnique.mockResolvedValue({
  id: 'd', caseId: 'c', filePath: FILE, status: 'INDEXED', documentType, tags: {}, documentSummary: 'A dispute about a key.',
  filing: filingType ? { id: 'f', filingType, volumeNumber: 2 } : null, case: { id: 'c', name: 'Doe v. Roe' },
});
const repair = async (pages: number[], options: object = {}) => {
  const response = await POST(
    new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ pages, ...options }) }),
    { params: Promise.resolve({ id: 'd' }) },
  );
  expect(response.status).toBe(200);
  return response.json();
};
const rows = async () => (await (await (await connect(mockDbPath)).openTable('chunks')).query().toArray())
  .sort((a, b) => a.page_number - b.page_number || a.chunk_index - b.chunk_index);
const cached = (page: number) => mockPrisma.pageCache.upsert.mock.calls.map(c => c[0].create).find(c => c.pageNumber === page);

/** Real words have no digits: aa, ba, ca ... */
const nth = (i: number) => String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26));

describe("page repair of a Reporter's Record", () => {
  beforeAll(() => fs.writeFileSync(FILE, ''));
  beforeEach(() => {
    fs.rmSync(mockDbPath, { recursive: true, force: true });
    mockPrisma.pageCache.upsert.mockClear();
    mockOcr.mockReset().mockResolvedValue({ text: '', confidence: 0 });
    mockRender.mockReset().mockResolvedValue({ buffer: Buffer.from('render'), width: 10, height: 10, placeholder: true });
    mockCandidate.mockReset().mockResolvedValue(null);
    jest.spyOn(PDFParser.prototype, 'loadDocument').mockResolvedValue({} as never);
    jest.spyOn(PDFParser.prototype, 'releaseDocument').mockResolvedValue();
    jest.spyOn(PDFParser.prototype, 'pageHasImages').mockResolvedValue(true);
    jest.spyOn(PDFParser.prototype, 'getOcrCandidateImage').mockImplementation(mockCandidate);
  });
  afterAll(() => fs.rmSync(mockDir, { recursive: true, force: true }));

  it.each([
    ['both type fields', "Reporter's Record", "Reporter's Record"],
    ['only the filing type', 'Notice', "Reporter's Record"],
    ['only the document type', "Reporter's Record", null],
  ])('stores the printed lines when %s names a transcript', async (_n, documentType, filingType) => {
    setDocument(documentType, filingType);
    await repair([1]);
    const page = await rows();
    expect(Math.min(...page.map(r => r.start_line))).toBe(1);
    expect(Math.max(...page.map(r => r.end_line))).toBe(25);
    expect(page.map(r => r.text).join('\n')).toContain('8  Q. Where is the garage key?\n9  A. It is on the table.');
    expect(page.map(r => r.speakers).join('')).toContain('|THE COURT|');
    expect(JSON.parse(cached(1).structuredJson).producer).toBe('rr');
  });

  // The same steps as a full ingest, on the whole volume.
  it('gives the same text, lines and speakers as a full ingest', async () => {
    const { produceStructuredPages } = await import('@/lib/ingestion/structure-producer');
    const { StructuredChunker } = await import('@/lib/ingestion/structured-chunker');
    const { LangChainTextChunker } = await import('@/lib/ingestion/langchain-text-chunker');
    const { speakerTurnsByPage, stampTranscriptLines } = await import('@/lib/ingestion/transcript-stamps');
    const pages = (await new PDFParser().extractTextForRR(FILE)).filter(p => p.pageNumber === 1);
    await produceStructuredPages({ filePath: FILE, pages, ocrThreshold: 50, transcriptDoc: true });
    const chunks = await new StructuredChunker(new LangChainTextChunker())
      .chunkPages(pages, 'd', 'c', { caseName: 'Doe v. Roe', filingType: "Reporter's Record", documentSummary: 'A dispute about a key.' });
    for (const c of chunks) stampTranscriptLines(c, speakerTurnsByPage(pages));

    setDocument("Reporter's Record", "Reporter's Record");
    await repair([1]);
    expect((await rows()).map(r => [r.text, r.start_line, r.end_line, r.speakers])).toEqual(
      chunks.map(c => [c.text, c.metadata.startLine ?? 0, c.metadata.endLine ?? 0, c.metadata.speakers ?? '']));
  });

  it('does not give line numbers to another kind of document', async () => {
    setDocument('Motion', 'Motion');
    await repair([1]);
    for (const r of await rows()) expect([r.start_line, r.end_line, r.speakers]).toEqual([0, 0, '']);
  });

  const SCAN = 'The tenant returned the garage key on Friday. '.repeat(5).trim();
  const fromRender = async (b: Buffer) => ({ text: b.toString() === 'render' ? SCAN : 'Stamp 4', confidence: 90 });

  it('draws the page when the picture on it gives only a few words', async () => {
    setDocument("Reporter's Record", "Reporter's Record");
    mockCandidate.mockResolvedValue({ buffer: Buffer.from('picture'), imageIndex: 0 });
    mockOcr.mockImplementation(fromRender);
    await repair([2]);
    expect((await rows()).map(r => r.text).join()).toContain('returned the garage key');
  });

  // One picture can give enough text to look like a full page.
  it('draws the page when the picture on it gives a part of the page', async () => {
    setDocument('Motion', 'Motion');
    mockCandidate.mockResolvedValue({ buffer: Buffer.from('picture'), imageIndex: 0 });
    mockRender.mockResolvedValue({ buffer: Buffer.from('render'), width: 10, height: 10, placeholder: false });
    const part = 'The upper picture shows the front door of the house and the garage next to it, seen from the street in the morning.';
    const whole = `${part}\n${Array.from({ length: 30 }, (_, i) => `Item${nth(i)} garage key${nth(i)}`).join('\n')}`;
    mockOcr.mockImplementation(async (b: Buffer) => ({ text: b.toString() === 'render' ? whole : part, confidence: 90 }));
    await repair([2]);
    expect((await rows()).map(r => r.text).join('\n')).toContain(`Item${nth(29)} garage key${nth(29)}`);
    expect(cached(2).text).toBe(whole);
  });

  it('does not read a white stand-in image when the picture gave the text', async () => {
    setDocument('Motion', 'Motion');
    mockCandidate.mockResolvedValue({ buffer: Buffer.from('picture'), imageIndex: 0 });
    mockOcr.mockImplementation(async (b: Buffer) => ({ text: b.toString() === 'render' ? SCAN.replace(/\w+/g, (w, i) => w + i).repeat(3) : SCAN, confidence: 90 }));
    await repair([2]);
    expect(cached(2).text).toBe(SCAN);
  });

  it('keeps the old rows when the picture is a stamp and OCR of the page fails', async () => {
    setDocument('Motion', 'Motion');
    mockCandidate.mockResolvedValue({ buffer: Buffer.from('picture'), imageIndex: 0 });
    mockOcr.mockResolvedValue({ text: SCAN, confidence: 90 });
    await repair([2]);
    const before = (await rows()).map(r => r.text);
    mockOcr.mockImplementation(async (b: Buffer) => {
      if (b.toString() === 'render') throw new Error('server down');
      return { text: 'Stamp 4', confidence: 90 };
    });
    await repair([2]);
    expect((await rows()).map(r => r.text)).toEqual(before);
  });

  it('keeps the old rows when the picture is a stamp and OCR refuses the page', async () => {
    setDocument('Motion', 'Motion');
    mockCandidate.mockResolvedValue({ buffer: Buffer.from('picture'), imageIndex: 0 });
    mockOcr.mockResolvedValue({ text: SCAN, confidence: 90 });
    await repair([2]);
    const before = (await rows()).map(r => r.text);
    mockOcr.mockImplementation(async (b: Buffer) => (b.toString() === 'render' ? { text: '', confidence: 0, rejected: true } : { text: 'Stamp 4', confidence: 90 }));
    await repair([2]);
    expect((await rows()).map(r => r.text)).toEqual(before);
  });

  it('draws the page when it has a short label and no usable picture', async () => {
    setDocument("Reporter's Record", "Reporter's Record");
    mockOcr.mockImplementation(fromRender);
    await repair([3]);
    expect((await rows()).map(r => r.text).join()).toContain('returned the garage key');
  });

  it('keeps the old rows of a page when this reading gives no text', async () => {
    setDocument("Reporter's Record", "Reporter's Record");
    mockCandidate.mockResolvedValue({ buffer: Buffer.from('picture'), imageIndex: 0 });
    mockOcr.mockResolvedValue({ text: SCAN, confidence: 90 });
    await repair([1, 2]);
    const before = (await rows()).map(r => [r.id, r.page_number]);
    expect(before.some(([, p]) => p === 2)).toBe(true);
    mockPrisma.pageCache.upsert.mockClear();
    mockOcr.mockResolvedValue({ text: '', confidence: 0, rejected: true, rejectionReasons: ['repetition-loop'] });

    await repair([2]);
    expect((await rows()).map(r => [r.id, r.page_number])).toEqual(before);
    expect(mockPrisma.pageCache.upsert).not.toHaveBeenCalled();

    // Page 1 is read again in the same call. Page 2 still keeps its rows.
    await repair([1, 2]);
    expect((await rows()).filter(r => r.page_number === 2).map(r => r.id)).toEqual(before.filter(([, p]) => p === 2).map(([i]) => i));
    expect((await rows()).length).toBe(before.length);
  });

  it('keeps the old rows when a forced repair reads no text, not the bad text layer', async () => {
    setDocument('Motion', 'Motion');
    mockOcr.mockResolvedValue({ text: SCAN, confidence: 90 });
    await repair([1], { forceOcr: true });
    const before = (await rows()).map(r => r.text);
    expect(before.join()).toContain('returned the garage key');
    mockOcr.mockResolvedValue({ text: '', confidence: 0, rejected: true });
    expect((await repair([1], { forceOcr: true })).keptOldPages).toEqual([1]);
    expect((await rows()).map(r => r.text)).toEqual(before);
  });

  it('keeps the old rows when the drawing gives a few words and OCR refuses the rest', async () => {
    const { preprocessImage } = jest.requireMock('@/lib/ingestion/image-preprocessor');
    preprocessImage.mockImplementation(async () => Buffer.from('prepared'));
    setDocument('Motion', 'Motion');
    mockOcr.mockResolvedValue({ text: SCAN, confidence: 90 });
    await repair([2]);
    const before = (await rows()).map(r => r.text);
    mockOcr.mockImplementation(async (b: Buffer) => (b.toString() === 'render'
      ? { text: 'Stamp 4', confidence: 90 } : { text: '', confidence: 0, rejected: true }));
    const result = await repair([2]);
    preprocessImage.mockImplementation(async (b: Buffer) => b);
    expect(result).toMatchObject({ ocrRejectedPages: [2], inkedNoTextPages: [], keptOldPages: [2] });
    expect((await rows()).map(r => r.text)).toEqual(before);
  });

  it('keeps the longer text when the drawing of the page gives less', async () => {
    setDocument("Reporter's Record", "Reporter's Record");
    mockCandidate.mockResolvedValue({ buffer: Buffer.from('picture'), imageIndex: 0 });
    mockOcr.mockImplementation(async (b: Buffer) => ({ text: b.toString() === 'render' ? 'key' : 'Photo of the garage key', confidence: 90 }));
    await repair([2]);
    expect((await rows()).map(r => r.text).join()).toContain('Photo of the garage key');
  });
});
