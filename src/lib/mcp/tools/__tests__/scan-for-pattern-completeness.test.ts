/** @jest-environment node */
/**
 * The `completeness` object of each scan answer (docs/tasks/24). It must agree
 * with the sentences in `warnings`. Every passage is SYNTHETIC.
 */

import { clearCorpusDenominatorCache } from '../../corpus-denominator';
import { makeRealStore, type RealStore } from './real-store-harness';

let dbPath = '';
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => dbPath }));

let real: RealStore;
const DOCS = [{ id: 'doc-1', caseId: 'case-1', fileName: 'one.pdf', pageCount: 45, status: 'INDEXED' }];
const database = () => ({
  ...(real.context().database as any),
  document: {
    findUnique: jest.fn(async ({ where }: any) => DOCS.find((d) => d.id === where.id) ?? null),
    findMany: jest.fn(async () => DOCS),
    groupBy: jest.fn(async () => [{ status: 'INDEXED', _count: { _all: 1 } }, { status: 'DISCOVERED', _count: { _all: 3 } }]),
  },
  pageCache: { findMany: jest.fn(async () => []) },
  pageScore: { findMany: jest.fn(async () => []) },
});
const scan = (params: any, overlay: any = {}) => real.scan(params, { database: database() as any, ...overlay });

beforeAll(async () => {
  // One write, so that the keyword index covers every row.
  real = await makeRealStore(Array.from({ length: 40 }, (_, i) => `The copper kettle number ${i} stood by the door.`));
  dbPath = real.dbPath;
}, 60_000);
afterAll(() => real.cleanup());
beforeEach(() => clearCorpusDenominatorCache());

const PAGES = { pagesTotal: 45, pagesWithChunk: 40, pagesNoText: 0, pagesUnexplained: 5 };

it('is on an answer with rows, and says what the index covers', async () => {
  const res = await scan({ pattern: '[k]ettle [n]umber 7\\b' });
  expect(res.results).toHaveLength(1);
  expect(res.completeness).toMatchObject({
    completenessVersion: 1, exhaustiveOverIndex: true, provenAbsence: false, method: 'full-scan', verified: true,
    truncated: false, poolCapped: false, scanned: 40, filter: null, scope: 'corpus',
    indexedChunks: 40, documentsIndexed: 1, documentsTotal: 4, coverage: 0.25, pages: PAGES,
    caveats: ['phrase-over-chunk-or-page-break-not-found'],
  });
});

it.each([
  ['a full scan', { pattern: '[z]zyzx' }, 'full-scan'],
  ['a covered keyword pass', { pattern: '\\bzzyzx\\b|\\bquartzite\\b' }, 'fts+regex'],
  ['a list of phrases', { patterns: ['zzyzx', 'purple anvil'] }, 'full-scan'],
])('proves an absence with %s', async (_name, params, method) => {
  const { completeness, warnings } = await scan(params);
  expect(completeness).toMatchObject({ exhaustiveOverIndex: true, provenAbsence: true, method, documentsTotal: 4 });
  expect(warnings.join(' ')).toMatch(/proven absent from/);
});

const BREAK_NOTE = /runs over the end of a chunk or a page/;

it.each([
  ['a pattern', { pattern: '[p]urple\\s+anvil' }],
  ['a pattern with a gap', { pattern: '[p]urple.{1,9}anvil' }],
  ['a phrase in a list', { patterns: ['copper kettle', 'purple anvil'] }],
])('says that an absent phrase can still be over a break: %s', async (_name, params) => {
  expect((await scan(params)).warnings.join(' ')).toMatch(BREAK_NOTE);
});

it.each([
  ['one word', { pattern: '[z]zyzx' }],
  ['a list of single words', { patterns: ['zzyzx'] }],
  ['a phrase that is found', { patterns: ['copper kettle'] }],
])('does not say so for %s', async (_name, params) => {
  expect((await scan(params)).warnings.join(' ')).not.toMatch(BREAK_NOTE);
});

it('is not exhaustive while rows remain, or on a later page', async () => {
  const first = await scan({ pattern: '[k]ettle', limit: 30 });
  expect(first.nextCursor).toBeDefined();
  expect(first.completeness).toMatchObject({ exhaustiveOverIndex: false, provenAbsence: false });
  const second = await scan({ pattern: '[k]ettle', limit: 30, cursor: first.nextCursor });
  expect(second.nextCursor).toBeUndefined();
  expect(second.completeness.exhaustiveOverIndex).toBe(false);
  expect(second.completeness.caveats).toContain('later-page-of-a-longer-answer');
});

it('says when the keyword pool was capped', async () => {
  const { completeness, nextCursor } = await scan({ pattern: '\\bkettle\\b', limit: 2 });
  expect(nextCursor).toBeDefined();
  expect(completeness).toMatchObject({ method: 'fts+regex', poolCapped: true, exhaustiveOverIndex: false, candidatePool: 10 });
});

it('does not call the pool capped when a full scan took over', async () => {
  // 5 candidates of 40 for one row, and none of them matches: the tool scans instead.
  const { completeness, candidatePool } = await scan({ pattern: '\\bkettle\\b.{0,40}\\bzzyzx\\b', limit: 1 });
  expect(candidatePool).toBe(5);
  expect(completeness).toMatchObject({ method: 'full-scan', poolCapped: false, exhaustiveOverIndex: true, provenAbsence: true });
});

it('claims nothing for a branch that keywords may miss', async () => {
  const { completeness } = await scan({ pattern: 'purple zzyzx' });
  expect(completeness).toMatchObject({ exhaustiveOverIndex: false, provenAbsence: false, coveredKeywordSet: false });
});

it('says that keyword rows are not verified', async () => {
  const { completeness } = await scan({ pattern: 'copper kettle', mode: 'keyword' });
  expect(completeness).toMatchObject({ verified: false, exhaustiveOverIndex: false });
});

it('names the filter, and counts only what it covers', async () => {
  const { completeness } = await scan({ patterns: ['zzyzx'], documentId: 'doc-1', pages: [2, 3, 44] });
  expect(completeness).toMatchObject({
    exhaustiveOverIndex: true, provenAbsence: true, scope: 'filter', filter: 'pages 2, 3, 44 of this document', indexedChunks: 2,
    pages: { pagesTotal: 3, pagesWithChunk: 2, pagesNoText: 0, pagesUnexplained: 1 },
  });
  expect(completeness).not.toHaveProperty('documentsTotal');

  const other = (await scan({ pattern: '[z]zyzx', whereClauses: ['page_number IN (2)'] })).completeness;
  expect(other).toMatchObject({ scope: 'filter', filter: '`whereClauses`', indexedChunks: 1, pages: null });
  expect(other.pagesUnavailableReason).toEqual(expect.any(String));
});

it.each([{ pattern: 'kettle' }, { patterns: ['kettle'] }])('never calls an empty page an absence: %j', async (what) => {
  const { completeness } = await scan({ ...what, documentId: 'doc-1', pages: [44] });
  expect(completeness).toMatchObject({ exhaustiveOverIndex: false, provenAbsence: false, scanned: 0, indexedChunks: 0 });
  expect(completeness.caveats).toContain('nothing-searched');
});

it('gives null, not 0, when the figures cannot be read', async () => {
  dbPath = '/nonexistent/lancedb';
  try {
    const { completeness } = await scan({ pattern: '[z]zyzx' });
    // The scan read the table to its end, so it is exhaustive. How much of the corpus that is, nobody knows.
    expect(completeness).toMatchObject({ exhaustiveOverIndex: true, indexedChunks: null, pages: null });
  } finally {
    dbPath = real.dbPath;
  }
});

it('is not exhaustive when chunks are outside the keyword index', async () => {
  await real.add(['a zebra crossing']);
  const { completeness } = await scan({ pattern: '\\bzzyzx\\b|\\bquartzite\\b' });
  expect(completeness).toMatchObject({ exhaustiveOverIndex: false, provenAbsence: false, chunksOutsideKeywordIndex: 1 });
});

it.each([{ pattern: '[z]zyzx' }, { patterns: ['zzyzx'] }])('is not exhaustive when the scan read fewer chunks than the index holds: %j', async (params) => {
  const short = Object.assign(Object.create(real.store), {
    snapshot: async () => short,
    scanTextColumn: async () => (await real.store.scanTextColumn({ limit: 1000, offset: 0 })).slice(0, 12),
  });
  const { completeness, warnings } = await scan(params, { vectorStore: short });
  expect(completeness).toMatchObject({ exhaustiveOverIndex: false, provenAbsence: false, scanned: 12 });
  expect(warnings.join(' ')).toMatch(/were not read. This is not proof of absence/);
});
