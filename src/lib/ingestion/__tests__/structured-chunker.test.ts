import { StructuredChunker, splitLongText, truncateMiddle } from '../structured-chunker';
import type { Chunk, Exhibit, ITextChunker, PageText, SacContext } from '../text-chunker';
import type { DocparseBlock } from '../docparse-types';

class FakeInner implements ITextChunker {
  pagesCalls: PageText[][] = [];
  async chunkPages(pages: PageText[], documentId: string, caseId: string): Promise<Chunk[]> {
    this.pagesCalls.push(pages);
    return pages.map((p, i) => ({
      text: `INNER:${p.pageNumber}`,
      metadata: { documentId, caseId, pageNumber: p.pageNumber, chunkIndex: i, isExhibit: false },
    }));
  }
  async chunkExhibitText(text: string): Promise<Chunk[]> {
    return [{ text: `INNER-EX:${text}`, metadata: { documentId: 'd', caseId: 'c', pageNumber: 1, chunkIndex: 0, isExhibit: true } }];
  }
  dispose(): void {}
}

const block = (type: DocparseBlock['type'], text: string, order: number): DocparseBlock =>
  ({ type, text, bbox: [0, 0, 100, 100], order });

const page = (pageNumber: number, blocks?: DocparseBlock[]): PageText =>
  ({ pageNumber, text: 'raw page text', ...(blocks ? { blocks } : {}) });

const SAC: SacContext = { caseName: 'In re Doe', filingType: 'motion' };

describe('StructuredChunker', () => {
  it('delegates ENTIRELY when no page has blocks (byte-identical path)', async () => {
    const inner = new FakeInner();
    const chunker = new StructuredChunker(inner);
    const pages = [page(1), page(2)];
    const chunks = await chunker.chunkPages(pages, 'd', 'c', SAC);
    expect(chunks.map(c => c.text)).toEqual(['INNER:1', 'INNER:2']);
    expect(inner.pagesCalls[0]).toBe(pages);
  });

  it('chunks structured pages with heading prefix and furniture excluded', async () => {
    const chunker = new StructuredChunker(new FakeInner());
    const pages = [page(1, [
      block('page_header', 'Filed 1/01/2026 District Clerk', 0),
      block('heading', 'ORDERS ABOUT CONDUCT', 1),
      block('paragraph', 'All parties are ordered to behave.', 2),
      block('page_number', 'Page 1 of 2', 3),
    ])];
    const chunks = await chunker.chunkPages(pages, 'd', 'c', SAC);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].text).toBe('[Case: In re Doe | Filing: motion]\n\nORDERS ABOUT CONDUCT\nAll parties are ordered to behave.');
    expect(chunks[0].text).not.toContain('District Clerk');
    expect(chunks[0].text).not.toContain('Page 1 of 2');
  });

  it('bounds the summary and budgets the prefix against the body', async () => {
    const chunker = new StructuredChunker(new FakeInner());
    const bigSummary = 'S'.repeat(600);
    const longPara = 'A sentence about the case. '.repeat(80); // ~2160 chars
    const pages = [page(1, [block('paragraph', longPara.trim(), 0)])];
    const chunks = await chunker.chunkPages(pages, 'd', 'c', { caseName: 'X', documentSummary: bigSummary });
    // summary truncated
    expect(chunks[0].text.length).toBeLessThanOrEqual(1000 + 20); // prefix+body ≈ PROSE_MAX
    for (const c of chunks) {
      expect(c.text.length).toBeLessThanOrEqual(1020);
    }
    expect(chunks.length).toBeGreaterThan(1); // long para split
  });

  it('keeps small tables atomic and splits big tables with header repeat', async () => {
    const chunker = new StructuredChunker(new FakeInner());
    const smallTable = 'Date | Amount\n2024-01-01 | $100\n2024-02-01 | $110';
    const bigRows = Array.from({ length: 120 }, (_, i) => `2024-01-${String(i % 28 + 1).padStart(2, '0')} | Mortgage payment number ${i} | $${1450 + i}.00`);
    const bigTable = ['Date | Description | Amount', ...bigRows].join('\n');
    const pages = [page(1, [
      block('heading', 'Damages Schedule', 0),
      block('table', smallTable, 1),
      block('table', bigTable, 2),
    ])];
    const chunks = await chunker.chunkPages(pages, 'd', 'c');
    expect(chunks[0].text).toBe('Damages Schedule\n' + smallTable);
    const bigFragments = chunks.slice(1);
    expect(bigFragments.length).toBeGreaterThan(1);
    for (const f of bigFragments) {
      expect(f.text).toContain('Date | Description | Amount'); // header repeated
      expect(f.text.length).toBeLessThanOrEqual(2048 + 100);
    }
    // no rows lost
    const joined = bigFragments.map(f => f.text).join('\n');
    for (const r of [bigRows[0], bigRows[59], bigRows[119]]) expect(joined).toContain(r);
  });

  it('merges structured and delegated pages in page order with unique chunkIndex', async () => {
    const inner = new FakeInner();
    const chunker = new StructuredChunker(inner);
    const pages = [
      page(1), // unstructured → inner
      page(2, [block('paragraph', 'structured content on page two', 0)]),
      page(3), // unstructured → inner
    ];
    const chunks = await chunker.chunkPages(pages, 'd', 'c');
    expect(chunks.map(c => c.metadata.pageNumber)).toEqual([1, 2, 3]);
    expect(chunks.map(c => c.metadata.chunkIndex)).toEqual([0, 1, 2]);
    expect(inner.pagesCalls[0].map(p => p.pageNumber)).toEqual([1, 3]);
  });

  it('heading resets per following content; heading never duplicated in body', async () => {
    const chunker = new StructuredChunker(new FakeInner());
    const pages = [page(1, [
      block('heading', 'I. INTRODUCTION', 0),
      block('paragraph', 'Intro text.', 1),
      block('heading', 'II. ARGUMENT', 2),
      block('paragraph', 'Argument text.', 3),
    ])];
    const chunks = await chunker.chunkPages(pages, 'd', 'c');
    expect(chunks).toHaveLength(2);
    expect(chunks[0].text).toBe('I. INTRODUCTION\nIntro text.');
    expect(chunks[1].text).toBe('II. ARGUMENT\nArgument text.');
    expect(chunks[0].text.match(/I\. INTRODUCTION/g)).toHaveLength(1);
  });

  it('delegates exhibit chunking and dispose to the inner chunker', async () => {
    const chunker = new StructuredChunker(new FakeInner());
    const ex: Exhibit = { documentId: 'd', caseId: 'c', pageNumber: 1, imagePath: '/x.png', ocrText: 'x' };
    const chunks = await chunker.chunkExhibitText('exhibit text', ex);
    expect(chunks[0].text).toBe('INNER-EX:exhibit text');
    expect(() => chunker.dispose()).not.toThrow();
  });

  it('emits clean-OCR figures as their own gated chunks (phase 3a)', async () => {
    const chunker = new StructuredChunker(new FakeInner());
    const cleanText = 'Discovery was impossible during trial because the account records were sealed by the lower court.';
    const noisyText = '1!£ ..%% 3« »| 0x0 §§ 12 34 56 78 90 ---- ==== ####';
    const chunks = await chunker.chunkPages([
      page(1, [
        block('paragraph', 'Prose before the figure appears on the page here.', 0),
        block('figure', cleanText, 1),
        block('figure', noisyText, 2),   // fails alpha-ratio gate
        block('figure', 'too short', 3), // fails length gate
      ]),
    ], 'd', 'c', SAC);
    const figs = chunks.filter(c => c.metadata.blockType === 'figure');
    expect(figs).toHaveLength(1);
    expect(figs[0].text).toContain('Figure: ' + cleanText);
    expect(figs[0].metadata.blockOrders).toEqual([1]);
    expect(chunks.some(c => c.text.includes('0x0'))).toBe(false);
  });

  it('table chunks carry tableMarkdown metadata (phase 2)', async () => {
    const chunker = new StructuredChunker(new FakeInner());
    const t: DocparseBlock = { ...block('table', 'A | B\n1 | 2', 0), markdown: '| A | B |\n| --- | --- |\n| 1 | 2 |' };
    const chunks = await chunker.chunkPages([page(1, [t])], 'd', 'c', SAC);
    const table = chunks.find(c => c.metadata.blockType === 'table')!;
    expect(table.metadata.tableMarkdown).toContain('| A | B |');
  });

  // docs/tasks/93-chunker-drops-page-text.md
  describe('no page text is dropped (task 93)', () => {
    const chunk = (blocks: DocparseBlock[]) =>
      new StructuredChunker(new FakeInner()).chunkPages([page(1, blocks)], 'd', 'c', SAC);
    const SAC_PREFIX = '[Case: In re Doe | Filing: motion]\n\n';

    it('adds a heading that another heading follows to the next chunk', async () => {
      const chunks = await chunk([
        block('heading', 'ARGUMENT', 0),
        block('heading', 'A. The notice was late', 1),
        block('paragraph', 'The notice came after the deadline.', 2),
      ]);
      expect(chunks.map(c => c.text)).toEqual([
        SAC_PREFIX + 'ARGUMENT\nA. The notice was late\nThe notice came after the deadline.',
      ]);
      expect(chunks[0].metadata.headingPath).toBe('A. The notice was late');
      expect(chunks[0].metadata.blockOrders).toEqual([2]);
    });

    it('adds the unused heading once, and moves no split point', async () => {
      const long = 'A sentence about the notice. '.repeat(80).trim();
      const before = await chunk([block('heading', 'B. Second', 1), block('paragraph', long, 2)]);
      const after = await chunk([
        block('heading', 'A. First', 0), block('heading', 'B. Second', 1), block('paragraph', long, 2),
      ]);
      expect(before.length).toBeGreaterThan(1);
      expect(after.map(c => c.text.replace('A. First\n', ''))).toEqual(before.map(c => c.text));
      expect(after.filter(c => c.text.includes('A. First'))).toHaveLength(1);
    });

    it('writes a last heading as its own heading chunk', async () => {
      const chunks = await chunk([
        block('paragraph', 'The notice came after the deadline.', 0),
        block('heading', 'PRAYER', 1),
      ]);
      expect(chunks.map(c => c.text)).toEqual([
        SAC_PREFIX + 'The notice came after the deadline.',
        SAC_PREFIX + 'PRAYER',
      ]);
      expect(chunks[1].metadata.blockType).toBe('heading');
      expect(chunks[1].metadata.blockOrders).toEqual([1]);
      expect(chunks[1].metadata.pageNumber).toBe(1);
    });

    it('writes a long run of headings as heading chunks, not in front of the paragraph', async () => {
      const run = Array.from({ length: 60 }, (_, i) => block('heading', `Contents entry number ${i} of the brief`, i));
      const chunks = await chunk([...run, block('paragraph', 'Body text.', 60)]);
      const all = chunks.map(c => c.text).join('\n');
      for (const h of run) expect(all).toContain(h.text);
      expect(chunks[chunks.length - 1].text).toBe(SAC_PREFIX + run[59].text + '\nBody text.');
      expect(chunks.slice(0, -1).every(c => c.metadata.blockType === 'heading')).toBe(true);
      for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(1000);
    });

    it('splits a long figure and keeps its middle', async () => {
      const lines = Array.from({ length: 70 }, (_, i) => `Message ${i} says that the keys were left at the desk.`);
      const text = lines.join('\n'); // about 3,600 characters
      const chunks = await chunk([block('figure', text, 0)]);
      expect(chunks.length).toBeGreaterThan(1);
      const all = chunks.map(c => c.text).join('\n');
      for (const l of lines) expect(all).toContain(l);
      for (const c of chunks) {
        expect(c.text.startsWith(SAC_PREFIX + 'Figure: ')).toBe(true);
        expect(c.metadata.blockType).toBe('figure');
        expect(c.metadata.blockOrders).toEqual([0]);
      }
    });

    it('splitLongText cuts at a line break, then a space, then anywhere, and drops no text', () => {
      expect(splitLongText('short', 10)).toEqual(['short']);
      expect(splitLongText('one two\nthree', 10)).toEqual(['one two', 'three']);
      expect(splitLongText('one two three', 10)).toEqual(['one two', 'three']);
      expect(splitLongText('x'.repeat(25), 10)).toEqual(['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)]);
    });
  });

  it('truncateMiddle keeps both ends on word boundaries', () => {
    const long = 'ORDERS ABOUT PROPERTY AND USE OF MONEY DURING DIVORCE CASES FILED IN THE DISTRICT COURTS OF TRAVIS COUNTY TEXAS UNDER THE STANDING ORDER PROVISIONS APPLICABLE TO FAMILY LAW MATTERS GENERALLY';
    const t = truncateMiddle(long, 96);
    expect(t.length).toBeLessThanOrEqual(96 + 3);
    expect(t).toContain('ORDERS ABOUT');
    expect(t).toContain('…');
    expect(truncateMiddle('short', 96)).toBe('short');
  });
});
