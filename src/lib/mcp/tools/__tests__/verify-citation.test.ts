/** @jest-environment node */
/**
 * `verify_citation` (docs/tasks/91) on a real table. The matching itself has its
 * own suite (`page-text.test.ts`). Every document and passage is SYNTHETIC.
 */

import { VerifyCitationTool, MAX_ITEMS, type CitationItem } from '../verify-citation';
import { getAllTools } from '../index';
import { makeRealStore, type RealStore } from './real-store-harness';

const CONFIG = { enabled: true, settings: {}, rateLimitPerMinute: 0 };
const DOCS = [
  { id: 'doc-a', caseId: 'case-1', fileName: 'record.pdf', pageCount: 40, tags: {} },
  { id: 'doc-b', caseId: 'case-1', fileName: 'motion.pdf', pageCount: 9, tags: {} },
  { id: 'doc-draft', caseId: 'case-1', fileName: 'order.pdf', pageCount: 3, tags: { recordStatus: 'draft' } },
  { id: 'doc-none', caseId: 'case-1', fileName: 'letter.pdf', pageCount: null, tags: {} },
  { id: 'doc-other', caseId: 'case-2', fileName: 'other.pdf', pageCount: 5, tags: {} },
];
const LONG = 'This page has enough words of its own to be a real page of text in the index.';

let real: RealStore;
let logger: Record<string, jest.Mock>;

beforeAll(async () => {
  real = await makeRealStore();
  const page = (documentId: string, n: number, text: string, extra = {}) =>
    real.add([text], { documentId, page: n, ...extra });
  await page('doc-a', 1, `[Case: Roe v. Doe | Summary: the silver spoon was lost]\n\nThe lantern fell from the tin roof at noon. ${LONG}`);
  await page('doc-a', 2, `He paid 500 dollars for the lamp. ${LONG}`);
  await page('doc-a', 4, `${LONG} After that the court will`);
  await page('doc-a', 5, `take a recess until two. The clerk shall file the order. ${LONG}`);
  await page('doc-a', 6, 'Page 6');
  await page('doc-a', 7, [8, 9, 10, 11, 12, 13].map((n, i) => `${n}  ${['Then he said', 'that he had', 'paid it', 'all in', 'dollars and', 'left at once.'][i]}`).join('\n'));
  await page('doc-a', 30, `The clerk shall file the order. ${LONG}`);
  const note = { type: 'highlight', author: 'A. Reader', comment: 'the witness lied about it', coveredText: 'The brass key' };
  await page('doc-a', 20, `[HIGHLIGHTED by A. Reader: "the witness lied about it"] "The brass key"\n[Case: Roe | Summary: a purple feather]\n\nThe brass key was on the table. ${LONG}`, { metadata: { annotations: JSON.stringify([note]) } });
  await page('doc-a', 21, `[OLD NOTE] the clock was wrong\nThe green gate was shut. ${LONG}`, { metadata: { annotations: JSON.stringify([note]) } });
  await page('doc-b', 3, `The clerk shall file the order. The copper kettle was sold. ${LONG}`);
  await page('doc-b', 9, `The clerk shall file the order. ${LONG}`);
  await page('doc-draft', 1, `It is ordered that the gate stays open. ${LONG}`);
  await page('doc-gone', 1, `The iron gate was never painted. ${LONG}`);
  await page('doc-other', 1, `The violet door was locked. ${LONG}`, { caseId: 'case-2' });
}, 60_000);
afterAll(() => real.cleanup());
afterEach(() => jest.restoreAllMocks());

function context(overlay: Record<string, unknown> = {}) {
  const ctx: any = real.context(overlay as any);
  logger = ctx.logger;
  ctx.database.document.findMany = jest.fn(async ({ where }: any) =>
    DOCS.filter((d) => (where.id ? where.id.in.includes(d.id) : where.caseId.in.includes(d.caseId))));
  ctx.database.case.findMany = jest.fn(async ({ where }: any) =>
    where.id.in.filter((id: string) => /^case-[12]$/.test(id)).map((id: string) => ({ id })));
  return ctx;
}
const run = (params: any, overlay = {}) =>
  new VerifyCitationTool().execute(params, context(overlay), CONFIG) as Promise<any>;
const check = async (item: Partial<CitationItem>) => {
  const res = await run({ items: [{ documentId: 'doc-a', page: 1, ...item }] });
  expect(res.error).toBeUndefined();
  return { ...res.data.results[0], all: res.data };
};

describe('the verdicts', () => {
  it.each<[string, Partial<CitationItem>, string, string | undefined]>([
    ['the words on the page', { quote: 'the lantern fell from the tin roof' }, 'verified', 'exact'],
    ['a line number between the words', { quote: 'he had paid it all', page: 7 }, 'verified', 'across-line-number'],
    ['two pages, cited to the first', { quote: 'the court will take a recess', page: 4 }, 'verified', 'across-pages'],
    ['two pages, cited to the second', { quote: 'the court will take a recess', page: 5 }, 'verified', 'across-pages'],
    ['other punctuation', { quote: 'The lantern, fell from the tin roof' }, 'near-match', 'punctuation'],
    ['a number that the quotation leaves out', { quote: 'paid dollars', page: 2 }, 'near-match', 'skipped-number'],
    ['another number', { quote: 'He paid 600 dollars for the lamp', page: 2 }, 'near-match', 'different-number'],
    ['a line number used as a word', { quote: 'all in 12 dollars', page: 7 }, 'near-match', 'different-number'],
    ['the next page', { quote: 'take a recess until two', page: 4 }, 'found-elsewhere', undefined],
    ['another document', { quote: 'the copper kettle was sold' }, 'found-elsewhere', undefined],
    ['words that are nowhere', { quote: 'the moon is made of cheese' }, 'not-matched', undefined],
    ['only in the line that the indexer added', { quote: 'the silver spoon was lost' }, 'not-matched', undefined],
    ['only in another case', { quote: 'the violet door was locked' }, 'not-matched', undefined],
    ['only in rows of a document that is gone', { quote: 'the iron gate was never painted' }, 'not-matched', undefined],
    ['a page with no text', { quote: 'the moon is made of cheese', page: 3 }, 'cannot-check', 'no-indexed-text'],
    ['a page with a page number only', { quote: 'the moon is made of cheese', page: 6 }, 'cannot-check', 'little-text'],
    ['a page after the last page', { quote: 'the moon', page: 41 }, 'cannot-check', 'page-out-of-range'],
    ['a document with no chunks', { quote: 'the moon', documentId: 'doc-none' }, 'cannot-check', 'document-not-indexed'],
    ['words left out with three dots', { quote: 'the lantern … at noon' }, 'cannot-check', 'altered-quote'],
    ['a word put in brackets', { quote: 'the [old] lantern fell' }, 'cannot-check', 'altered-quote'],
  ])('%s', async (_name, item, verdict, reason) => {
    const res = await check(item);
    expect([res.verdict, res.reason]).toEqual([verdict, reason]);
    expect(res.all.counts[verdict]).toBe(1);
    expect(res.all).toMatchObject({ pageBasis: 'pdf', searchFinished: true });
  });

  it('lists the hit on another page beside `cannot-check`', async () => {
    const res = await check({ quote: 'the copper kettle was sold', page: 3 });
    expect(res).toMatchObject({ verdict: 'cannot-check', reason: 'no-indexed-text', pageTextLength: 0 });
    expect(res.foundOn).toEqual([{ doc: 'd2', page: 3 }]);
    expect(res.all.documents.d2).toMatchObject({ documentId: 'doc-b', label: 'motion.pdf' });
  });

  it('lists three other pages, the nearest one of the same document first, and the total', async () => {
    const res = await check({ quote: 'the clerk shall file the order', page: 7 });
    expect(res.verdict).toBe('found-elsewhere');
    expect(res.foundOn).toEqual([{ doc: 'd1', page: 5 }, { doc: 'd1', page: 30 }, { doc: 'd2', page: 3 }]);
    expect(res.foundOnTotal).toBe(4);
  });

  it('marks a draft on the row and in the label', async () => {
    const res = await check({ quote: 'the gate stays open', documentId: 'doc-draft' });
    expect(res).toMatchObject({ verdict: 'verified', draft: true });
    expect(res.all.documents.d1).toMatchObject({ label: expect.stringContaining('DRAFT, filing not confirmed'), recordStatus: 'draft' });
    expect(res.all.notes.join(' ')).toContain('draft: true');
  });

  it('says that `not-matched` is weak, and gives the length of the page text', async () => {
    const res = await check({ quote: 'the moon is made of cheese' });
    expect(res.all.notes.join(' ')).toContain('does not prove');
    expect(res.pageTextLength).toBeGreaterThan(80);
  });

  it.each([
    ['the text beside a comment', 'the brass key was on the table', 20, 'verified'],
    ['the comment of a reader', 'the witness lied about it', 20, 'not-matched'],
    ['the summary after the comment', 'a purple feather', 20, 'not-matched'],
    // The comment cannot be told from the page, so the chunk is not used.
    ['a chunk with other markers than its annotations', 'the clock was wrong', 21, 'cannot-check'],
    ['the page text of that chunk', 'the green gate was shut', 21, 'cannot-check'],
  ])('reads the annotations from the store: %s', async (_name, quote, page, verdict) => {
    expect((await check({ quote, page })).verdict).toBe(verdict);
  });

  it('says what a quotation over two pages can hide', async () => {
    const res = await check({ quote: 'the court will take a recess', page: 4 });
    expect(res.all.notes.join(' ')).toMatch(/`across-pages`.*footer/);
    expect((await check({ quote: 'the lantern fell' })).all.notes).toEqual([]);
  });

  it('sends no text of a page', async () => {
    const res = await check({ quote: 'the lantern fell' });
    expect(JSON.stringify(res.all)).not.toMatch(/tin roof|enough words/);
  });
});

describe('many items', () => {
  it('keeps the order and the ids, and names each document once', async () => {
    const { data } = await run({
      items: [
        { id: 'fn 3', quote: 'the copper kettle', documentId: 'doc-b', page: 3 },
        { quote: 'the lantern fell', documentId: 'doc-a', page: 1 },
        { quote: 'the violet door', documentId: 'doc-other', page: 1, caseId: 'case-2' },
        { quote: 'the tin roof', documentId: 'doc-a', page: 1, caseId: 'case-1' },
      ],
    });
    expect(data.results.map((r: any) => [r.id, r.doc, r.verdict])).toEqual([
      ['fn 3', 'd1', 'verified'], ['2', 'd2', 'verified'], ['3', 'd3', 'verified'], ['4', 'd2', 'verified'],
    ]);
    expect(Object.keys(data.documents)).toHaveLength(3);
  });

  it('finds an open quotation in a document that another item cites', async () => {
    const { data } = await run({
      items: [
        { quote: 'the copper kettle was sold', documentId: 'doc-a', page: 1 },
        { quote: 'the clerk shall file', documentId: 'doc-b', page: 3 },
      ],
    });
    expect(data.results[0]).toMatchObject({ verdict: 'found-elsewhere', foundOn: [{ doc: 'd2', page: 3 }] });
  });
});

describe('an unfinished check', () => {
  const items = [
    { quote: 'the lantern fell', documentId: 'doc-a', page: 1 },
    { quote: 'the moon is made of cheese', documentId: 'doc-a', page: 1 },
    { quote: 'the copper kettle', documentId: 'doc-b', page: 3 },
  ];

  it('never says `not-matched` after the time ran out', async () => {
    let now = 1_000_000;
    const ctx = context();
    const store = await real.store.snapshot();
    const scan = store.scanTextColumn.bind(store);
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    ctx.vectorStore = {
      documentPages: store.documentPages.bind(store),
      scanTextColumn: async (o: any) => { const rows = await scan(o); now += 60_000; return rows; },
    };
    const { data } = (await new VerifyCitationTool().execute({ items }, ctx, CONFIG)) as any;
    expect(data.results.map((r: any) => [r.verdict, r.reason])).toEqual([
      ['verified', 'exact'], ['cannot-check', 'time-ran-out'], ['cannot-check', 'time-ran-out'],
    ]);
    expect(data.searchFinished).toBe(false);
    expect(data.notes.join(' ')).toContain('Time ran out');
  });

  it('never says `not-matched` when the store gives fewer rows than it holds', async () => {
    const store = await real.store.snapshot();
    const vectorStore = {
      documentPages: store.documentPages.bind(store),
      scanTextColumn: async (o: any) => (await store.scanTextColumn(o)).slice(1),
    };
    const { data } = await run({ items }, { vectorStore });
    expect(data.counts['not-matched']).toBe(0);
    expect(data.searchFinished).toBe(false);
  });
});

describe('the input', () => {
  const ok = { quote: 'the lantern', documentId: 'doc-a', page: 1 };

  it.each<[string, any, RegExp]>([
    ['a line key', { items: [{ ...ok, lineStart: 4 }] }, /items\[0\].*"lineStart".*Line checks are not supported yet/],
    ['an unknown key at the top', { items: [ok], quote: 'x' }, /unknown parameter/],
    ['no items', { items: [] }, /1 to \d+/],
    ['too many items', { items: Array(MAX_ITEMS + 1).fill(ok) }, /1 to \d+/],
    ['an item that is not an object', { items: ['x'] }, /items\[0\]/],
    ['an empty quotation', { items: [ok, { ...ok, quote: '  ' }] }, /items\[1\]\.quote/],
    ['a quotation with no word', { items: [{ ...ok, quote: '…' }] }, /no word/],
    ['a very long quotation', { items: [{ ...ok, quote: 'word '.repeat(500) }] }, /longer than/],
    ['page 0', { items: [{ ...ok, page: 0 }] }, /page/],
    ['a page that is a text', { items: [{ ...ok, page: '3' }] }, /page/],
    ['an unknown document', { items: [ok, { ...ok, documentId: 'nope' }] }, /items\[1\]: document not found/],
    ['the wrong case', { caseId: 'case-2', items: [ok] }, /items\[0\]: the document is not in that case/],
    ['an unknown case', { items: [{ ...ok, caseId: 'case-9' }] }, /case not found/],
  ])('refuses %s', async (_name, params, message) => {
    const res = await run(params);
    expect(res).toMatchObject({ success: false, errorCode: 'INVALID_PARAMS' });
    expect(res.error).toMatch(message);
  });

  it('writes no quotation to the log', async () => {
    await run({ items: [{ ...ok, quote: 'the moon is made of cheese' }] });
    await run({ items: [{ ...ok, quote: 'the moon is made of cheese', documentId: 'nope' }] });
    const lines = JSON.stringify(Object.values(logger).flatMap((fn) => fn.mock.calls));
    expect(lines).not.toContain('cheese');
  });

  it('counts the rows of a document that is gone', async () => {
    await run({ items: [ok] });
    expect(logger.info).toHaveBeenCalledWith('Citations checked', expect.objectContaining({ rowsOfNoDocument: 1 }));
  });
});

it('is in both profiles and needs no model', () => {
  const tool = getAllTools().find((t) => t.getMetadata().name === 'verify_citation')!;
  expect(tool.getMetadata()).toMatchObject({ category: 'search', profiles: ['local', 'routed'] });
});
