import { produceStructuredPages } from '../structure-producer';
import { StructuredChunker } from '../structured-chunker';
import type { DocparseBlock, DocparsePageResult } from '../docparse-types';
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

    describe('when the text layer holds other words than the page (task 52)', () => {
      const PAGE_TEXT = `${OCR_TEXT}\nThe landlord wrote about two spare doors, one broken window and three unpaid bills for the upper floor.`;
      // Letters moved by a broken font: the same length, no word in common.
      const garble = (s: string) => s.replace(/[a-z]/gi, c => String.fromCharCode((c.toLowerCase().charCodeAt(0) - 97 + 13) % 26 + 97));
      const layer = { ...STAMP, text: garble(PAGE_TEXT) };

      it('indexes the OCR text of a page with an unreadable text layer', async () => {
        const p = { ...page(1, PAGE_TEXT.length, PAGE_TEXT), textFromOcr: true, textLayerSuspect: true };
        const { counters, text } = await run(p, [layer, { ...FOOTER, text: garble('Copy page number') }, SCAN], '');
        expect(count(text, PHRASE)).toBe(1);
        expect(counters.ocrTextKeptPages).toBe(1);
      });

      it('does the same when nobody said the layer is bad, as after a resume', async () => {
        const p = { ...page(1, PAGE_TEXT.length, PAGE_TEXT), textFromOcr: true };
        const { text } = await run(p, [layer, SCAN], '');
        expect(count(text, PHRASE)).toBe(1);
      });

      it('never deletes a good text layer because of a forced repair', async () => {
        // OCR misreads one amount and also reads the ledger in the picture.
        const prose = `${PAGE_TEXT} The deposit was 7351 dollars.`;
        const ledger = Array.from({ length: 40 }, (_, i) => `${1000 + i * 7} 01/02/2030 ${i}45.10`).join('\n');
        const ocr = `${prose.replace('7351', '7361')}\n${ledger}`;
        const p = { ...page(1, ocr.length, ocr), textFromOcr: true, textLayerSuspect: true };
        const { text } = await run(p, [{ ...STAMP, text: prose }, SCAN], ledger);
        expect(text).toContain('7351');
      });

      it('keeps a good text layer when OCR gives other words', async () => {
        const ocr = 'Seven green boats crossed that quiet lake before sunrise while eleven tired rowers sang slow songs about winter, bread, salt and distant mountains.'.repeat(4);
        const p = { ...page(1, ocr.length, ocr), textFromOcr: true, textLayerSuspect: true };
        const { text } = await run(p, [{ ...STAMP, text: PAGE_TEXT }, SCAN], '');
        expect(count(text, PHRASE)).toBe(1);
      });

      it('reads a page where only one of two fonts is broken', async () => {
        const good = 'This second part has a good font and names the plumber, the painter, the roofer, the gardener and all their unpaid work in full detail, with dates, prices, tools and materials.';
        const ocr = `${PAGE_TEXT}\n${good}`;
        const p = { ...page(1, ocr.length, ocr), textFromOcr: true, textLayerSuspect: true };
        const { text } = await run(p, [layer, { ...STAMP, text: good, order: 1 }, SCAN], '');
        expect(count(text, PHRASE)).toBe(1);
        expect(text).toContain('the plumber');
      });

      it('indexes the OCR text when the text layer has no spaces between the words', async () => {
        const p = { ...page(1, PAGE_TEXT.length, PAGE_TEXT), textFromOcr: true, textLayerSuspect: true };
        const { text } = await run(p, [{ ...STAMP, text: PAGE_TEXT.split('\n').map(l => l.replace(/[^a-z]/gi, '')).join('\n') }, SCAN], '');
        expect(count(text, PHRASE)).toBe(1);
      });

      it.each([
        ['a short cover page', 'EXHIBIT 12 Lease Agreement between landlord and tenant for the garage'],
        ['another alphabet', 'Арендатор вернул ключ от гаража в пятницу утром. Хозяин закрыл дверь и ушёл домой.'],
      ])('indexes the OCR text of %s', async (_n, ocr) => {
        const p = { ...page(1, ocr.length, ocr), textFromOcr: true, textLayerSuspect: true };
        const { text } = await run(p, [{ ...STAMP, text: 'Qzvk xrwp bnmt ghjk lpqw zxcv trds mnbv kjhg wqrt plmk' }, SCAN], '');
        expect(text).toContain(ocr.slice(0, 40));
      });

      it('never removes a name, a code, a citation or a stamp that OCR misread or skipped', async () => {
        const kept = ['Hesper Vandry, Torvin Keldale, Quillon Marsk, Ysolde Brint, Dorrin Falk, Mirelle Oost', '000088',
          'must pay $45 within 14 days, see 3 RR 45:12 and 2 CR 88', 'Договор Acme Holdings подписан утром', 'QX-7741 ZB-1190 KL-3307'];
        const ocr = `${PAGE_TEXT}\nmust pay $46 within 11 days, see 3 RR 46:12 and 2 CR 86 Acme Holdings 000038`;
        const p = { ...page(1, ocr.length, ocr), textFromOcr: true, textLayerSuspect: true };
        const { text } = await run(p, [layer, ...kept.map((t, i) => ({ ...STAMP, text: t, order: i + 1 })), SCAN], '');
        for (const t of [PHRASE, ...kept]) expect(text).toContain(t);
      });

      it('keeps every block in its place and adds the OCR text after them', async () => {
        const last = 'The clerk noted that the landlord';
        const amount = 'The rent was $1,250 a month, see 3 RR 45:12';
        const ocr = `${PAGE_TEXT}\nThe rent was $1.250 a month, see 3 RR 45.12\n${last}`;
        const p = { ...page(1, ocr.length, ocr), textFromOcr: true, textLayerSuspect: true };
        await run(p, [layer, { ...STAMP, text: amount, order: 1 }, { ...STAMP, text: last, order: 2 }, SCAN], '');
        const texts = p.blocks!.filter(b => b.type === 'paragraph').map(b => b.text);
        expect(texts).toEqual([layer.text, amount, last, ocr]);
        // The chunks of the text layer are the same as without the OCR text.
        const chunk = (blocks: DocparseBlock[]) => new StructuredChunker({} as never)
          .chunkPages([{ ...p, blocks }], 'd', 'c').then(c => c.map(x => [x.text, x.metadata.blockType, x.metadata.blockOrders]));
        const all = await chunk(p.blocks!);
        const before = await chunk(p.blocks!.filter(b => !b.ocrCopy));
        expect(all.slice(0, before.length)).toEqual(before);
        expect(all.slice(before.length).map(c => c[1])).toEqual(['page_ocr']);
        // The numbers of the next page do not move, or the quote check joins no pages.
        const next = { ...page(2, 40, 'The next page.'), blocks: [{ ...STAMP, text: 'The next page.' }] };
        const two = await new StructuredChunker({} as never).chunkPages([p, next], 'd', 'c');
        expect(two.map(c => [c.metadata.chunkIndex, c.metadata.pageNumber, c.metadata.blockType === 'page_ocr'])).toEqual([
          ...before.map((_, i) => [i, 1, false]), [before.length, 2, false], [before.length + 1, 1, true],
        ]);
      });

      it('keeps a two-digit page stamp when a date in the OCR text has the same number', async () => {
        const ocr = `${PAGE_TEXT}\nSigned on May 12, 2030`;
        const p = { ...page(1, ocr.length, ocr), textFromOcr: true };
        const { text } = await run(p, [{ ...STAMP, text: '12' }, SCAN], '');
        expect(text).toMatch(/^12$/m);
      });

      it('indexes the OCR text when half of the text layer has no letters', async () => {
        const good = 'This second part names the plumber, the painter, the roofer, the gardener and all their unpaid work in full detail.';
        const ocr = `${PAGE_TEXT}\n${good}`;
        const p = { ...page(1, ocr.length, ocr), textFromOcr: true, textLayerSuspect: true };
        const { text } = await run(p, [{ ...STAMP, text: '\uFFFD\uFFFD\uFFFD '.repeat(80) }, { ...STAMP, text: good, order: 1 }, SCAN], '');
        expect(count(text, PHRASE)).toBe(1);
      });

      it('keeps readable blocks, also when a repair forces OCR', async () => {
        const p = { ...page(1, PAGE_TEXT.length, PAGE_TEXT), textFromOcr: true, textLayerSuspect: true };
        const { counters } = await run(p, [{ ...STAMP, text: PAGE_TEXT }, SCAN], '');
        expect(p.blocks!.map(b => b.type)).toEqual(['paragraph', 'figure']);
        expect(p.blocks![0].bbox).toEqual(STAMP.bbox);
        expect(counters.ocrTextKeptPages).toBeUndefined();
      });

      it('keeps the blocks when OCR read only a few words', async () => {
        const p = { ...page(1, 60, 'Stamp 4'), textFromOcr: true, textLayerSuspect: true };
        const { counters } = await run(p, [{ ...STAMP, text: PAGE_TEXT }, SCAN], '');
        expect(counters.ocrTextKeptPages).toBeUndefined();
      });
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
