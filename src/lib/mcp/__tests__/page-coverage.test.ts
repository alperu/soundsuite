/** @jest-environment node */
/**
 * Pages of indexed documents that a search cannot read (docs/tasks/96). A real
 * LanceDB table and invented documents.
 */

import { clearCorpusDenominatorCache, getCorpusDenominator, getPageFigures, provenAbsenceClause } from '../corpus-denominator';
import { CorpusStatusTool, CORPUS_STATUS_VERSION } from '../tools/corpus-status';
import { makeRealStore, type RealStore } from '../tools/__tests__/real-store-harness';

let dbPath = '';
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => dbPath }));

const DOCS = [
  { id: 'doc-1', caseId: 'case-1', fileName: 'one.pdf', pageCount: 5, status: 'INDEXED' },
  { id: 'doc-2', caseId: 'case-2', fileName: 'two.pdf', pageCount: 3, status: 'FIXING_PARTIAL' },
  { id: 'doc-3', caseId: 'case-2', fileName: 'three.pdf', pageCount: null, status: 'INDEXED' },
  { id: 'doc-4', caseId: 'case-2', fileName: 'four.pdf', pageCount: 90, status: 'DISCOVERED' },
];
/** Page 3 of doc-1 is blank. A chunk beats the mark on page 4. */
const MARKS = [
  { documentId: 'doc-1', pageNumber: 3, source: 'empty' },
  { documentId: 'doc-1', pageNumber: 4, source: 'image-only' },
];

let real: RealStore;
const database = () => ({
  document: {
    findMany: jest.fn(async () => DOCS),
    count: jest.fn(async () => 1),
    aggregate: jest.fn(async () => ({ _max: { updatedAt: null } })),
    groupBy: jest.fn(async ({ by, where }: any) => {
      const ids: string[] | undefined = where?.caseId?.in ?? (where?.caseId ? [where.caseId] : undefined);
      const groups = new Map<string, any>();
      for (const d of DOCS.filter((x) => !ids || ids.includes(x.caseId))) {
        const key = by.map((k: 'status' | 'caseId') => d[k]).join();
        if (!groups.has(key)) groups.set(key, { status: d.status, caseId: d.caseId, _count: { _all: 0 } });
        groups.get(key)._count._all++;
      }
      return [...groups.values()];
    }),
  },
  pageCache: { findMany: jest.fn(async () => []) },
  pageScore: { findMany: jest.fn(async () => MARKS) },
  case: { findMany: jest.fn(async () => [{ id: 'case-1', name: 'Roe' }, { id: 'case-2', name: 'Doe' }]) },
  jobLog: { findFirst: jest.fn(async () => null) },
});
const ctx = () => real.context({ database: database() as any });
const status = async (params = {}) =>
  (new CorpusStatusTool() as any).executeImpl(params, ctx(), { enabled: true, settings: {} });

beforeAll(async () => {
  real = await makeRealStore();
  for (const page of [1, 1, 2, 4]) await real.add(['some words'], { documentId: 'doc-1', caseId: 'case-1', page });
  for (const page of [1, 2, 3]) await real.add(['some words'], { documentId: 'doc-2', caseId: 'case-2', page });
  await real.add(['some words'], { documentId: 'doc-3', caseId: 'case-2', page: 1 });
}, 60_000);
afterAll(() => real.cleanup());
beforeEach(() => { clearCorpusDenominatorCache(); dbPath = real.dbPath; });

it('does not give the figures of one profile to another', async () => {
  expect((await getCorpusDenominator(ctx()))!.indexedChunks).toBe(8);
  dbPath = '/nonexistent/other-profile/lancedb';
  expect((await getCorpusDenominator(ctx()))!.indexedChunks).toBeNull();
});

const ONE = { pagesTotal: 5, pagesWithChunk: 3, pagesNoText: 1, pagesUnexplained: 1 };

describe('page figures', () => {
  it('explains each page of a document', async () => {
    expect((await getPageFigures(ctx(), { documentId: 'doc-1' })).pages).toEqual(ONE);
  });

  it('counts only the pages asked for', async () => {
    expect((await getPageFigures(ctx(), { documentId: 'doc-1', pages: [2, 3, 9] })).pages)
      .toEqual({ pagesTotal: 2, pagesWithChunk: 1, pagesNoText: 1, pagesUnexplained: 0 });
  });

  it('reads the table once for calls made at the same time', async () => {
    const db = database();
    const context = real.context({ database: db as any });
    await Promise.all([getPageFigures(context, {}), getPageFigures(context, {}), getPageFigures(context, {})]);
    expect(db.document.findMany).toHaveBeenCalledTimes(1);
  });

  it('names the documents that have no page count', async () => {
    expect((await getPageFigures(ctx(), { caseIds: ['case-2'] })).pages)
      .toEqual({ pagesTotal: 3, pagesWithChunk: 3, pagesNoText: 0, pagesUnexplained: 0, documentsWithoutPageCount: 1 });
  });

  it('gives null and a reason for a document that is not indexed', async () => {
    expect(await getPageFigures(ctx(), { documentId: 'doc-4' }))
      .toEqual({ pages: null, pagesUnavailableReason: expect.stringMatching(/not indexed/) });
  });

  it('gives null and a reason when the table cannot be read', async () => {
    dbPath = '/nonexistent/lancedb';
    const den = await getCorpusDenominator(ctx());
    expect(den).toMatchObject({ pages: null, pagesUnavailableReason: expect.any(String) });
    expect(provenAbsenceClause(den)).toMatch(/pages without searchable text could not be counted$/);
    const res = await status();
    expect(res.pages).toBeNull();
    expect(res.pagesUnavailableReason).toEqual(expect.any(String));
    expect(res.cases[0].pages).toBeNull();
  });
});

describe('the absence sentence', () => {
  it('names the pages with no searchable text, for the scope', async () => {
    expect(provenAbsenceClause(await getCorpusDenominator(ctx(), ['case-1'])))
      .toMatch(/spanning all 1 documents in this case; 2 of 5 pages in those documents have no searchable text$/);
  });

  it('names both numbers when all documents are indexed', () => {
    expect(provenAbsenceClause({
      documentsIndexed: 4, documentsTotal: 4, indexedChunks: 80, coverage: 1, scope: 'corpus', asOf: '',
      pages: { pagesTotal: 50, pagesWithChunk: 48, pagesNoText: 1, pagesUnexplained: 1 },
    })).toMatch(/; 2 of 50 pages in those documents have no searchable text$/);
  });

  it('says which documents it means after the corpus figures', () => {
    expect(provenAbsenceClause({
      documentsIndexed: 2, documentsTotal: 4, indexedChunks: 80, coverage: 0.5, scope: 'case', asOf: '',
      corpus: { documentsIndexed: 5, documentsTotal: 9, coverage: 0.556 },
      pages: { pagesTotal: 50, pagesWithChunk: 48, pagesNoText: 1, pagesUnexplained: 1, documentsWithoutPageCount: 1 },
    })).toMatch(/corpus-wide, 55\.6%; 2 of 50 pages in the 2 documents of this case have no searchable text, and 1 has no page count$/);
  });
});

describe('corpus_status', () => {
  it('counts a document under repair as indexed, in both tools', async () => {
    const res = await status();
    expect(res.documents.indexed).toBe(3);
    expect(res.cases.map((c: any) => c.documentsIndexed)).toEqual([1, 2]);
    expect(res.documents.byStatus).toEqual(expect.objectContaining({ FIXING_PARTIAL: 1 }));
    expect((await getCorpusDenominator(ctx()))!.documentsIndexed).toBe(3);
  });

  it('gives the totals and each case', async () => {
    const res = await status();
    expect(res.corpusStatusVersion).toBe(CORPUS_STATUS_VERSION);
    expect(CORPUS_STATUS_VERSION).toBe(2);
    expect(res.pages).toEqual({ pagesTotal: 8, pagesWithChunk: 6, pagesNoText: 1, pagesUnexplained: 1, documentsWithoutPageCount: 1 });
    expect(res.cases[0].pages).toEqual(ONE);
    expect(res).not.toHaveProperty('pageLists');
  });

  it('lists the pages only when asked, and for the case asked', async () => {
    expect((await status({ includePageLists: true })).pageLists).toEqual([
      { documentId: 'doc-1', fileName: 'one.pdf', caseId: 'case-1', unexplainedPages: [5], noTextPages: [3] },
    ]);
    expect((await status({ includePageLists: true, caseId: 'case-2' })).pageLists).toEqual([]);
  });
});
