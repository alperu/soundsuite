/** @jest-environment node */
/**
 * A held VectorStore reads the current table, and the index update leaves other
 * open handles usable (docs/tasks/83 and 84). Real LanceDB tables: a mock cannot
 * show a stale version or a removed file. Every row is SYNTHETIC.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as lancedb from '@lancedb/lancedb';
import { MatchQuery, VectorStore } from '../vector-store';

let dbPath: string;
let store: VectorStore;
let other: VectorStore;

const open = async () => {
  const vs = new VectorStore({ dbPath, tableName: 'chunks' });
  await vs.initialize();
  return vs;
};
const chunks = (documentId: string, texts: string[]) =>
  texts.map((text, i) => ({
    text,
    embedding: [0.1, 0.2],
    metadata: { documentId, caseId: 'case-1', pageNumber: i + 1, chunkIndex: i, isExhibit: false },
  }));
const count = async (vs: VectorStore) => (await vs.scanTextColumn({ limit: 100_000 })).length;
const find = async (vs: VectorStore, word: string) =>
  (await vs.search({ ftsQuery: new MatchQuery(word, 'text'), limit: 100_000 })).length;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rawTable = async () => (await lancedb.connect(dbPath)).openTable('chunks');

beforeEach(async () => {
  dbPath = fs.mkdtempSync(path.join(os.tmpdir(), 'current-table-'));
  store = await open();
  await store.insertChunks(chunks('doc-1', ['A quartz vein.', 'A copper mine.']));
  other = await open();
});
afterEach(() => fs.rmSync(dbPath, { recursive: true, force: true }));

describe('a held store', () => {
  it('sees rows that another connection added', async () => {
    await other.insertChunks(chunks('doc-2', ['A zircon ring.']));
    expect(await find(store, 'zircon')).toBe(1);
    expect(await count(store)).toBe(3);
    expect(await store.findByDocument('doc-2')).toHaveLength(1);
  });

  it('deletes rows that another connection added', async () => {
    await other.insertChunks(chunks('doc-2', ['A zircon ring.', 'A zircon ring.']));
    await store.deleteByPages('doc-2', [1]);
    expect(await other.findByDocument('doc-2')).toHaveLength(1);
    await store.deleteByDocument('doc-2');
    expect(await other.findByDocument('doc-2')).toHaveLength(0);
  });

  it('gives a snapshot that another call cannot move', async () => {
    const view = await store.snapshot();
    await other.deleteByDocument('doc-1');
    await other.insertChunks(chunks('doc-2', ['A zircon ring.']));
    expect(await count(store)).toBe(1); // moves the held handle
    expect(await count(view)).toBe(2);
    expect(await count(await store.snapshot())).toBe(1);
  });
});

describe('tableState', () => {
  it('counts new and changed rows outside the keyword index', async () => {
    expect(await store.tableState()).toMatchObject({ indexedRows: 2, unindexedRows: 0 });
    await other.insertChunks(chunks('doc-2', ['A zircon ring.']));
    expect(await store.tableState()).toMatchObject({ indexedRows: 2, unindexedRows: 1 });
    await other.stampReadinessScore('doc-1', 90);
    expect((await store.tableState())?.unindexedRows).toBeGreaterThan(1);
  });
});

describe('optimizeIndex', () => {
  const twice = (i: number) => (i % 5 < 3 ? 'The lantern by the lantern.' : 'A copper mine.');

  it('puts every row in the index, and then the search loses none', async () => {
    await other.insertChunks(chunks('doc-2', Array.from({ length: 2000 }, (_, i) => twice(i))));
    expect(await find(store, 'lantern')).toBeLessThan(1200);
    expect(await other.optimizeIndex()).toBe('updated');
    expect(await store.tableState()).toMatchObject({ indexedRows: 2002, unindexedRows: 0 });
    expect(await find(store, 'lantern')).toBe(1200);
  });

  it('changes nothing when the index covers every row', async () => {
    const before = await store.tableState();
    expect(await store.optimizeIndex()).toBe('current');
    expect(await store.tableState()).toEqual(before);
  });

  it('leaves another held store able to read and write', async () => {
    await store.insertChunks(chunks('doc-2', ['A zircon ring.']));
    await sleep(300);
    await store.stampReadinessScore('doc-2', 90);
    expect(await store.optimizeIndex({ graceMs: 0, marginMs: 0 })).toBe('updated');
    expect(await find(other, 'zircon')).toBe(1);
    await other.stampReadinessScore('doc-1', 80);
    await other.insertChunks(chunks('doc-3', ['A zircon ring.']));
    await other.deleteByDocument('doc-2');
    expect(await find(store, 'zircon')).toBe(1);
    expect(await count(store)).toBe(3);
  });

  /** An old, quiet table: its newest version is older than the grace time. */
  const readerDuringUpdate = async (update: () => Promise<unknown>) => {
    await sleep(700);
    await other.insertChunks(chunks('doc-2', ['A zircon ring.'])); // the reader's version
    await sleep(1300);
    const reader = await store.snapshot();
    await other.deleteByDocument('doc-1'); // takes that version's file out of the table
    await other.stampReadinessScore('doc-2', 90);
    await update();
    return reader;
  };

  it('keeps the version that a reader opened just before the update', async () => {
    const reader = await readerDuringUpdate(() =>
      other.optimizeIndex({ graceMs: 1000, marginMs: 500 }));
    expect(await count(reader)).toBe(3);
    expect(await find(reader, 'zircon')).toBe(1);
    // It does remove the versions before that one.
    const left = (await (await rawTable()).listVersions()).map((v) => v.version);
    expect(Math.min(...left)).toBe((await reader.tableState())?.version);
  });

  it('control: a limit by age alone breaks that reader', async () => {
    const reader = await readerDuringUpdate(async () =>
      (await rawTable()).optimize({ cleanupOlderThan: new Date(Date.now() - 1000) }));
    await expect(count(reader)).rejects.toThrow(/not found/i);
  });

  it('reports busy when another write comes first, and changes nothing', async () => {
    await store.insertChunks(chunks('doc-2', ['A zircon ring.']));
    const table = (store as any).table;
    const spy = jest.spyOn(table, 'optimize').mockRejectedValue(
      new Error('lance error: Retryable commit conflict for version 9: preempted by concurrent transaction'));
    expect(await store.optimizeIndex()).toBe('busy');
    spy.mockRejectedValue(new Error('disk full'));
    await expect(store.optimizeIndex()).rejects.toThrow('disk full');
  });
});
