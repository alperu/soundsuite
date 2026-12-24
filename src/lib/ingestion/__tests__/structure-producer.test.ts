import { produceStructuredPages } from '../structure-producer';
import { StructuredChunker } from '../structured-chunker';
import type { DocparsePageResult } from '../docparse-types';
import type { ITaskOCREngine, OcrTask, OCRResult } from '../ocr-engine';
import type { PageText } from '../pdf-parser';

const OTSL = '<fcel>Date<fcel>Amount<nl><fcel>2024-01-01<fcel>$100<nl><fcel>2024-02-01<fcel>$110<nl>';

function fakeExtract(blocksPerPage: Record<number, DocparsePageResult['blocks']>) {
  return async (_fp: string, pageNums: number[]): Promise<DocparsePageResult[]> =>
    pageNums.filter(n => blocksPerPage[n]).map(n => ({ pageNumber: n, blocks: blocksPerPage[n], producer: 'pdf' as const }));
}

function fakeCrop(ok = true) {
  const calls: any[] = [];
  const fn = async (fp: string, pageNum: number, bbox: [number, number, number, number]) => {
    calls.push({ pageNum, bbox });
    return ok ? { buffer: Buffer.from('png'), bboxPt: bbox, widthPx: 400, heightPx: 300 } : null;
  };
  return { fn, calls };
}

class FakeEngine implements ITaskOCREngine {
  constructor(private tableText: string, private supports = true) {}
  tasks: OcrTask[] = [];
  async recognizeImage(): Promise<OCRResult> { return { text: 'flat', confidence: 1 }; }
  async recognizeTask(_b: Buffer, task: OcrTask): Promise<OCRResult> {
    this.tasks.push(task);
    return { text: this.tableText, confidence: 1 };
  }
  supportsTask(): boolean { return this.supports; }
  async terminate(): Promise<void> {}
}

const page = (pageNumber: number, textDensity: number, text = 'some page text'): PageText =>
  ({ pageNumber, text, textDensity });

describe('produceStructuredPages', () => {
  const TABLE_BLOCK = { type: 'table' as const, text: 'Date Amount\n2024-01-01 $100', bbox: [72, 100, 500, 300] as [number, number, number, number], order: 1 };
  const PARA_BLOCK = { type: 'paragraph' as const, text: 'Some prose.', bbox: [72, 50, 500, 90] as [number, number, number, number], order: 0 };

  it('attaches pdf blocks to born-digital pages and escalates tables via OTSL', async () => {
    const pages = [page(1, 500)];
    const crop = fakeCrop();
    const engine = new FakeEngine(OTSL);
    const counters = await produceStructuredPages({
      filePath: '/x.pdf', pages, ocrThreshold: 50, ocrEngine: engine,
      cropFn: crop.fn as any, extractFn: fakeExtract({ 1: [PARA_BLOCK, { ...TABLE_BLOCK }] }),
    });

    expect(counters).toEqual({ pdfBlockPages: 1, ocrFlatPages: 0, tableRegionsAttempted: 1, tableRegionsAccepted: 1, rrPages: 0, figuresOcrAttempted: 0, figuresOcrAccepted: 0 });
    const table = pages[0].blocks!.find(b => b.type === 'table')!;
    expect(table.html).toContain('<table>');
    expect(table.markdown).toContain('| Date | Amount |');
    expect(table.text).toBe('Date | Amount\n2024-01-01 | $100\n2024-02-01 | $110');
    expect(engine.tasks).toEqual(['table']);
  });

  it('keeps plain text when escalation is gate-rejected (empty text)', async () => {
    const pages = [page(1, 500)];
    const engine = new FakeEngine(''); // engine gate rejected → empty
    const counters = await produceStructuredPages({
      filePath: '/x.pdf', pages, ocrThreshold: 50, ocrEngine: engine,
      cropFn: fakeCrop().fn as any, extractFn: fakeExtract({ 1: [{ ...TABLE_BLOCK }] }),
    });
    expect(counters.tableRegionsAttempted).toBe(1);
    expect(counters.tableRegionsAccepted).toBe(0);
    const table = pages[0].blocks![0];
    expect(table.text).toBe(TABLE_BLOCK.text);
    expect(table.html).toBeUndefined();
  });

  it('skips escalation when engine lacks table support', async () => {
    const pages = [page(1, 500)];
    const engine = new FakeEngine(OTSL, false);
    const counters = await produceStructuredPages({
      filePath: '/x.pdf', pages, ocrThreshold: 50, ocrEngine: engine,
      cropFn: fakeCrop().fn as any, extractFn: fakeExtract({ 1: [{ ...TABLE_BLOCK }] }),
    });
    expect(counters.tableRegionsAttempted).toBe(0);
    expect(engine.tasks).toEqual([]);
  });

  it('scanned pages get one flat ocr block', async () => {
    const pages = [page(3, 5, 'ocr text from a scan')];
    const counters = await produceStructuredPages({
      filePath: '/x.pdf', pages, ocrThreshold: 50, ocrEngine: null,
      extractFn: fakeExtract({}),
    });
    expect(counters.ocrFlatPages).toBe(1);
    expect(pages[0].blocks).toEqual([{ type: 'paragraph', text: 'ocr text from a scan', bbox: null, order: 0 }]);
  });

  it('failed crop keeps plain text, extraction failure leaves pages unstructured', async () => {
    const pages = [page(1, 500)];
    const engine = new FakeEngine(OTSL);
    const c1 = await produceStructuredPages({
      filePath: '/x.pdf', pages, ocrThreshold: 50, ocrEngine: engine,
      cropFn: fakeCrop(false).fn as any, extractFn: fakeExtract({ 1: [{ ...TABLE_BLOCK }] }),
    });
    expect(c1.tableRegionsAccepted).toBe(0);
    expect(pages[0].blocks![0].text).toBe(TABLE_BLOCK.text);

    const pages2 = [page(1, 500)];
    const c2 = await produceStructuredPages({
      filePath: '/x.pdf', pages: pages2, ocrThreshold: 50, ocrEngine: engine,
      extractFn: async () => { throw new Error('boom'); },
    });
    expect(c2.pdfBlockPages).toBe(0);
    expect(pages2[0].blocks).toBeUndefined();
  });

  it('OCRs figure blocks via the ocr task (task #11)', async () => {
    const FIG = { type: 'figure' as const, text: '', bbox: [78, 73, 546, 462] as [number, number, number, number], order: 1 };
    const pages = [page(1, 500)];
    const engine = new FakeEngine('Screenshot text recovered from the exhibit image.');
    const crop = fakeCrop();
    const counters = await produceStructuredPages({
      filePath: '/x.pdf', pages, ocrThreshold: 50, ocrEngine: engine,
      cropFn: crop.fn as any, extractFn: fakeExtract({ 1: [PARA_BLOCK, { ...FIG }] }),
    });
    expect(counters.figuresOcrAttempted).toBe(1);
    expect(counters.figuresOcrAccepted).toBe(1);
    expect(engine.tasks).toContain('ocr');
    const fig = pages[0].blocks!.find(b => b.type === 'figure')!;
    expect(fig.text).toBe('Screenshot text recovered from the exhibit image.');
  });

  it('figure keeps empty text when OCR is gate-rejected', async () => {
    const FIG = { type: 'figure' as const, text: '', bbox: [78, 73, 546, 462] as [number, number, number, number], order: 0 };
    const pages = [page(1, 500)];
    const engine = new FakeEngine(''); // gate-rejected
    const counters = await produceStructuredPages({
      filePath: '/x.pdf', pages, ocrThreshold: 50, ocrEngine: engine,
      cropFn: fakeCrop().fn as any, extractFn: fakeExtract({ 1: [{ ...FIG }] }),
    });
    expect(counters.figuresOcrAccepted).toBe(0);
    expect(pages[0].blocks![0].text).toBe('');
  });

  // docs/tasks/95-keep-ocr-text.md
  describe('OCR text against a thin text layer (task 95)', () => {
    const OCR_TEXT = Array.from({ length: 14 }, (_, i) => `Item ${i}: the tenant returned the garage key in week ${i}.`).join('\n');
    const PHRASE = 'returned the garage key in week 7';
    const STAMP = { type: 'paragraph' as const, text: 'Received 01/02/2030 front desk', bbox: [400, 20, 560, 40] as [number, number, number, number], order: 0 };
    const FOOTER = { type: 'page_footer' as const, text: 'Copy 000123', bbox: [400, 760, 560, 780] as [number, number, number, number], order: 1 };
    const SCAN = { type: 'figure' as const, text: '', bbox: [0, 0, 612, 792] as [number, number, number, number], order: 2 };
    const run = async (p: PageText, blocks: DocparsePageResult['blocks'], figureOcr: string) => {
      const counters = await produceStructuredPages({
        filePath: '/x.pdf', pages: [p], ocrThreshold: 50, ocrEngine: new FakeEngine(figureOcr),
        cropFn: fakeCrop().fn as any, extractFn: fakeExtract({ 1: blocks.map(b => ({ ...b })) }),
      });
      const chunks = await new StructuredChunker({} as never).chunkPages([p], 'd', 'c');
      return { counters, text: chunks.map(c => c.text).join('\n') };
    };
    const count = (text: string, phrase: string) => text.split(phrase).length - 1;

    it('keeps the OCR text when the figure OCR is empty, and keeps the stamp', async () => {
      const p = { ...page(1, OCR_TEXT.length, OCR_TEXT), textFromOcr: true };
      const { counters, text } = await run(p, [STAMP, FOOTER, SCAN], '');
      expect(count(text, PHRASE)).toBe(1);
      expect(count(text, 'Received 01/02/2030')).toBe(1);
      expect(text).not.toContain('Copy 000123');
      expect(p.blocks!.some(b => b.type === 'page_footer')).toBe(true);
      expect(new Set(p.blocks!.map(b => b.order)).size).toBe(p.blocks!.length);
      expect(counters.ocrTextKeptPages).toBe(1);
    });

    it('does not index the same words twice when the figure OCR gives a small part', async () => {
      const p = { ...page(1, OCR_TEXT.length, OCR_TEXT), textFromOcr: true };
      const { text } = await run(p, [STAMP, SCAN], OCR_TEXT.split('\n').slice(6, 9).join('\n'));
      expect(count(text, PHRASE)).toBe(1);
    });

    it('keeps a block that has one word the OCR text does not have', async () => {
      const p = { ...page(1, OCR_TEXT.length, OCR_TEXT), textFromOcr: true };
      const almostCopy = { ...STAMP, text: 'the tenant returned the garage key in week 7 to Marlowe' };
      const { text } = await run(p, [almostCopy, SCAN], '');
      expect(text).toContain('to Marlowe');
    });

    it('keeps header text that only the page fallback indexed', async () => {
      const p = { ...page(1, OCR_TEXT.length, OCR_TEXT), textFromOcr: true };
      const { text } = await run(p, [FOOTER, SCAN], '');
      expect(count(text, PHRASE)).toBe(1);
      expect(text).toContain('Copy 000123');
    });

    it('uses the blocks when the figure OCR works', async () => {
      const p = { ...page(1, OCR_TEXT.length, OCR_TEXT), textFromOcr: true };
      const { counters, text } = await run(p, [STAMP, SCAN], OCR_TEXT);
      expect(count(text, PHRASE)).toBe(1);
      expect(p.blocks!.map(b => b.type)).toEqual(['paragraph', 'figure']);
      expect(counters.ocrTextKeptPages).toBeUndefined();
    });

    it('counts figure text that only the page fallback indexes', async () => {
      // Mostly digits, so it is no figure chunk. It is the only text, so the
      // chunker's page fallback indexes all of it.
      const ledger = Array.from({ length: 30 }, (_, i) => `${1000 + i} 01/02/2030 ${i}45.${i}0 9${i}1.00 fee`).join('\n');
      const ocr = 'Ledger page with a list of fees and amounts for the garage and the two storage rooms.';
      const p = { ...page(1, ocr.length, ocr), textFromOcr: true };
      const { counters, text } = await run(p, [SCAN], ledger);
      for (const line of ledger.split('\n')) expect(text).toContain(line);
      expect(counters.ocrTextKeptPages).toBeUndefined();
    });

    it('never touches a page whose text is not from OCR', async () => {
      const p = page(1, OCR_TEXT.length, OCR_TEXT);
      const { counters } = await run(p, [STAMP, FOOTER, SCAN], '');
      expect(p.blocks).toEqual([STAMP, FOOTER, SCAN]);
      expect(counters.ocrTextKeptPages).toBeUndefined();
    });
  });

  describe('transcriptDoc route (PLAN-rr-structure item 6)', () => {
    const rrPage = (pageNumber: number, rrLines: PageText['rrLines']): PageText => ({
      pageNumber,
      text: 'joined rr text',
      textDensity: 500,
      rrLines,
      pageHeight: 792,
    });

    it('keeps the RR blocks and the text of a page whose text came from OCR (task 95)', async () => {
      const lines = [{ lineNumber: 1, text: 'THE COURT: Be seated.', x0: 72, x1: 540, y: 720, height: 12 }];
      const run = async (textFromOcr: boolean) => {
        const p = { ...rrPage(1, lines), text: '1  THE COURT: Be seated.\n'.repeat(40), textFromOcr };
        const counters = await produceStructuredPages({
          filePath: '/x.pdf', pages: [p], ocrThreshold: 50, ocrEngine: null, transcriptDoc: true, extractFn: fakeExtract({}),
        });
        return { blocks: p.blocks, text: p.text, structureOnly: p.structureOnly, counters };
      };
      const fromOcr = await run(true);
      expect(fromOcr).toEqual(await run(false));
      expect(fromOcr.structureOnly).toBe(true);
      expect(fromOcr.blocks![0].lines![0].lineNumber).toBe(1);
    });

    it('builds RR blocks, flags ALL pages structureOnly, and never runs the extractor', async () => {
      let extractCalled = false;
      const pages: PageText[] = [
        rrPage(1, [{ lineNumber: null, text: 'CAUSE NO. 00-0000-XX', x0: 72, x1: 300, y: 700, height: 10 }]),
        rrPage(2, [
          { lineNumber: 1, text: 'THE COURT: Be seated.', x0: 72, x1: 540, y: 720, height: 12 },
          { lineNumber: 2, text: 'MR. DOE: Thank you.', x0: 72, x1: 540, y: 694, height: 12 },
        ]),
        // Page with no reconstructed lines (blank page) — still structureOnly.
        rrPage(3, []),
      ];
      const engine = new FakeEngine(OTSL);
      const counters = await produceStructuredPages({
        filePath: '/x.pdf', pages, ocrThreshold: 50, ocrEngine: engine,
        transcriptDoc: true,
        extractFn: async (...args) => { extractCalled = true; return fakeExtract({})(...(args as [string, number[]])); },
      });

      expect(extractCalled).toBe(false);
      expect(engine.tasks).toEqual([]);
      expect(counters.rrPages).toBe(2);
      expect(counters.pdfBlockPages).toBe(0);
      expect(pages.every(p => p.structureOnly === true)).toBe(true);
      expect(pages[0].blocks![0].type).toBe('page_header');
      const turn = pages[1].blocks![0];
      expect(turn.speaker).toBe('THE COURT');
      expect(turn.lineStart).toBe(1);
      expect(pages[2].blocks).toBeUndefined();
    });
  });
});
