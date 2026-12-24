/** @jest-environment node */
/** PageScore rows after a page repair (docs/tasks/96, item 6). Every text is SYNTHETIC. */

import { refreshPageScores } from '../refresh-page-scores';

const words = 'The witness said that the meeting was on the first day of the month and that she was there. '.repeat(8);

function db(rows: any[]) {
  const written: any[] = [];
  return {
    written,
    pageCache: { findMany: jest.fn(async ({ where }: any) => rows.filter((r) => where.pageNumber.in.includes(r.pageNumber))) },
    pageScore: {
      upsert: jest.fn(async (args: any) => { written.push(args); }),
    },
  };
}

describe('refreshPageScores', () => {
  it('gives a repaired page its chunk count and its new text figures', async () => {
    const database = db([{ pageNumber: 3, text: words, textDensity: words.length, source: 'ocr', confidence: null }]);
    const store = { chunkPages: jest.fn(async () => [3, 3]) };
    await refreshPageScores({ database, store, documentId: 'doc-1', pages: [3] });

    expect(store.chunkPages).toHaveBeenCalledWith({ documentId: 'doc-1', pages: [3] });
    expect(database.written).toHaveLength(1);
    const { where, create, update } = database.written[0];
    expect(where).toEqual({ documentId_pageNumber: { documentId: 'doc-1', pageNumber: 3 } });
    expect(update).toMatchObject({ chunkCount: 2, source: 'ocr', textDensity: words.length });
    expect(JSON.parse(update.flags)).not.toContain('LOW_CHUNK_COUNT');
    expect(create).toMatchObject({ documentId: 'doc-1', pageNumber: 3, ...update });
  });

  it('keeps a page with text and no chunk marked', async () => {
    const database = db([{ pageNumber: 2, text: words, textDensity: words.length, source: 'extract', confidence: null }]);
    await refreshPageScores({ database, store: { chunkPages: async () => [] }, documentId: 'doc-1', pages: [2] });
    expect(database.written[0].update.chunkCount).toBe(0);
    expect(JSON.parse(database.written[0].update.flags)).toContain('LOW_CHUNK_COUNT');
  });

  it('writes only the repaired pages, and none that it has no text row for', async () => {
    const database = db([{ pageNumber: 5, text: '', textDensity: 0, source: 'empty', confidence: null }]);
    await refreshPageScores({ database, store: { chunkPages: async () => [] }, documentId: 'doc-1', pages: [5, 6] });
    expect(database.written.map((w) => w.create.pageNumber)).toEqual([5]);
    expect(database.written[0].update).toMatchObject({ pageClass: 'blank', source: 'empty' });
  });
});
