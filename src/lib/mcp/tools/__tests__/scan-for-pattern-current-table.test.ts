/** @jest-environment node */
/**
 * A scan reads the current table, and says so when it could not read all of it
 * (docs/tasks/83 and 84). Real LanceDB tables. Every passage is SYNTHETIC.
 */

let mockDbPath = '';
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => mockDbPath }));

import type { VectorStore } from '../../../vector/vector-store';
import { clearCorpusDenominatorCache } from '../../corpus-denominator';
import { makeRealStore, type RealStore } from './real-store-harness';

const CLAIM = /proven|exhaustive over/i;
const MCP = { sessionId: 'session-1' };
/** `[l]` leaves no whole keyword, so this pattern always reads every row. */
const FULL = '[l]antern';
const WORD = '\\blantern\\b|\\bzircon\\b';

let real: RealStore;
const setUp = async (texts: string[]) => {
  real = await makeRealStore(texts);
  mockDbPath = real.dbPath;
  clearCorpusDenominatorCache();
};
afterEach(() => real.cleanup());

const said = (res: any) => res.warnings.join(' ');

describe('the current table (task 83)', () => {
  it.each([['a full scan', FULL], ['a keyword search', WORD]])(
    '%s finds rows that a second connection added', async (_name, pattern) => {
      await setUp(['A copper mine.', 'A quartz vein.']);
      await real.add(['The lantern fell.'], { store: await real.open() });
      const res = await real.scan({ pattern });
      expect(res.results).toHaveLength(1);
    });

  it('makes no proof when the scan read fewer chunks than the count', async () => {
    await setUp(['A copper mine.', 'A quartz vein.']);
    const old = await real.store.snapshot();
    await real.add(['The lantern fell.', 'The lantern rose.', 'A tin roof.'], { store: await real.open() });
    // A store that cannot refresh, as before this task.
    const stale = {
      search: old.search.bind(old),
      scanTextColumn: old.scanTextColumn.bind(old),
    } as unknown as VectorStore;
    const res = await real.scan({ pattern: FULL }, { vectorStore: stale });
    expect(res.results).toHaveLength(0);
    expect(said(res)).not.toMatch(CLAIM);
    expect(said(res)).toContain('3 chunks were not read');
  });

  it('still proves an absence when it read them all', async () => {
    await setUp(['A copper mine.', 'A quartz vein.']);
    const res = await real.scan({ pattern: FULL });
    expect(said(res)).toMatch(/proven absent from all 2 indexed chunks/);
  });

  it('does not name filtered chunks as a gap, or claim them as read', async () => {
    await setUp(['A copper mine.', 'A quartz vein.', 'A tin roof.']);
    const res = await real.scan({ pattern: FULL, whereClauses: ['page_number > 1'] });
    expect(said(res)).not.toContain('not read');
    expect(said(res)).not.toMatch(/proven absent from all 3/);
    expect(said(res)).toContain('2 of the 3');
  });

  it.each([['a full scan', FULL], ['a keyword search', WORD]])(
    '%s warns when the table changed between two pages', async (_name, pattern) => {
      await setUp(Array.from({ length: 12 }, (_, i) => `Row ${i}: the lantern fell.`));
      const first = await real.scan({ pattern, limit: 5 });
      const same = await real.scan({ pattern, limit: 5, cursor: first.nextCursor });
      expect(said(same)).not.toMatch(/changed/);

      const second = await real.open();
      await second.deleteByPages('doc-1', [1, 2, 3]);
      const res = await real.scan({ pattern, limit: 5, cursor: first.nextCursor });
      expect(said(res)).toMatch(/table changed since the page before.*repeat or be missing/);
    });

  /**
   * LanceDB gives rows with equal scores in another order when the limit
   * changes, and each page asks for a larger limit. On a copy of the real store
   * 1 to 90 of the first 1,000 rows were lost that way. A small table does not
   * show it, so this store moves the order on at each call.
   */
  it('gives each row once over all keyword pages when scores are equal', async () => {
    await setUp(Array.from({ length: 60 }, () => 'The lantern fell.'));
    let calls = 0;
    const moving = {
      search: async (q: any) => {
        const rows = await real.store.search({ ...q, limit: 1000 });
        const start = 7 * calls++;
        return [...rows.slice(start), ...rows.slice(0, start)].slice(0, q.limit);
      },
    } as unknown as VectorStore;
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const res = await real.scan({ pattern: WORD, limit: 20, cursor }, { vectorStore: moving });
      ids.push(...res.results.map((r: any) => r.chunkId));
      cursor = res.nextCursor;
    } while (cursor);
    expect(ids).toHaveLength(60);
    expect(new Set(ids).size).toBe(60);
  });

  it('gives each of two scans at the same time its own view', async () => {
    await setUp(Array.from({ length: 9000 }, (_, i) => `Row ${i}: ${i % 100 === 0 ? 'lantern' : 'copper'}.`));
    const second = await real.open();
    const [a] = await Promise.all([
      real.scan({ pattern: FULL, limit: 200 }),
      (async () => {
        await second.deleteByPages('doc-1', [1, 2, 3, 4, 5]);
        await real.scan({ pattern: FULL, limit: 1 });
      })(),
    ]);
    expect([89, 90]).toContain(a.results.length);
    expect(new Set(a.results.map((r: any) => r.page)).size).toBe(a.results.length);
  });
});

describe('an index that is behind (task 84)', () => {
  /** 60% hold the word twice: with one use in a row, the index loses nothing. */
  const behind = async () => {
    await setUp(['A copper mine.', 'A tin roof.']);
    await real.add(Array.from({ length: 2000 }, (_, i) =>
      (i % 5 < 3 ? 'The lantern by the lantern.' : 'A copper mine.')));
  };
  const allPages = async (pattern: string, overlay = {}) => {
    const ids = new Set<string>();
    let cursor: string | undefined;
    let last: any;
    do {
      last = await real.scan({ pattern, limit: 200, cursor }, overlay);
      for (const r of last.results) ids.add(r.chunkId);
      cursor = last.nextCursor;
    } while (cursor);
    return { ids, last };
  };

  it('an MCP caller gets every row, from a full scan', async () => {
    await behind();
    const { ids, last } = await allPages(WORD, MCP);
    expect(ids.size).toBe(1200);
    expect(last.strategy).toBe('full-scan');
  });

  it('the dashboard keeps the keyword search, and gets a warning with the number', async () => {
    await behind();
    const res = await real.scan({ pattern: WORD, limit: 50 });
    expect(res.strategy).toBe('fts+regex');
    expect(said(res)).toMatch(/2,000 of 2,002 chunks are not in the keyword index/);
  });

  it('makes no proof from the keyword index while it is behind', async () => {
    await behind();
    const res = await real.scan({ pattern: '\\bzircon\\b|\\bbasalt\\b' });
    expect(res.results).toHaveLength(0);
    expect(said(res)).not.toMatch(CLAIM);
    expect(said(res)).toMatch(/2,000 of 2,002/);
  });

  it('finds every row by keyword after the index update, with no warning', async () => {
    await behind();
    await real.store.optimizeIndex();
    const { ids, last } = await allPages(WORD, MCP);
    expect(ids.size).toBe(1200);
    expect(last.strategy).toBe('fts+regex');
    expect(said(last)).not.toMatch(/keyword index/);
  });

  it('starts a keyword cursor again from the first row when it must change to a full scan', async () => {
    await setUp(Array.from({ length: 12 }, () => 'The lantern fell.'));
    const first = await real.scan({ pattern: WORD, limit: 5 }, MCP);
    expect(first.strategy).toBe('fts+regex');
    await real.add(['The lantern by the lantern.']);
    const res = await real.scan({ pattern: WORD, limit: 50, cursor: first.nextCursor }, MCP);
    expect(res.strategy).toBe('full-scan');
    expect(res.results).toHaveLength(13);
    expect(said(res)).toMatch(/may repeat/);
  });
});
