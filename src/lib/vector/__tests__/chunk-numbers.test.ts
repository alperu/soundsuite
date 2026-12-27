/** Chunk numbers after a page repair (docs/tasks/52). */

import { planChunkNumbers, type NumberedRow } from '../chunk-numbers';

const row = (page: number, index: number, copy = false): NumberedRow => ({ page, index, copy });
/** `sizes[i]` chunks on page i + 1. */
const fullIngest = (...sizes: number[]) => {
  let next = 0;
  return sizes.flatMap((n, i) => Array.from({ length: n }, () => row(i + 1, next++)));
};

function repair(old: NumberedRow[], cleared: number[], fresh: NumberedRow[]): NumberedRow[] {
  const numbers = planChunkNumbers(old, new Set(cleared), fresh);
  old.forEach((r, i) => expect(numbers.old[i] === undefined).toBe(cleared.includes(r.page)));
  const all = [
    ...old.map((r, i) => ({ ...r, index: numbers.old[i]! })).filter(r => r.index !== undefined),
    ...fresh.map((r, i) => ({ ...r, index: numbers.fresh[i] })),
  ]
    .sort((a, b) => Number(a.copy) - Number(b.copy) || a.page - b.page || a.index - b.index);
  expect(new Set(all.map(r => r.index)).size).toBe(all.length);
  return all;
}

describe('planChunkNumbers', () => {
  it.each([
    ['more', [2, 5, 1, 2]], ['fewer', [2, 1, 1, 2]], ['as many', [2, 3, 1, 2]],
  ])('gives the numbers of a full ingest when a page gets %s chunks', (_n, sizes) => {
    const fresh = Array.from({ length: sizes[1] }, (_, i) => row(2, i));
    expect(repair(fullIngest(2, 3, 1, 2), [2], fresh)).toEqual(fullIngest(...sizes));
  });

  it('gives the numbers of a full ingest for the first, the last and a new page', () => {
    expect(repair(fullIngest(2, 3, 2), [1, 3], [row(1, 0), row(3, 1), row(3, 2), row(3, 3)])).toEqual(fullIngest(1, 3, 3));
    expect(repair(fullIngest(2, 0, 2), [2], [row(2, 0), row(2, 1)])).toEqual(fullIngest(2, 2, 2));
    expect(repair([], [1], [row(1, 0), row(1, 1)])).toEqual(fullIngest(2));
  });

  it('keeps a gap between old rows, before, after and inside a page', () => {
    const old = [row(1, 0), row(2, 2), row(2, 4), row(3, 5), row(4, 9)];
    expect(repair(old, [3], [row(3, 0), row(3, 1)]).map(r => r.index)).toEqual([0, 2, 4, 5, 6, 10]);
    expect(repair(old, [2], [row(2, 0)]).map(r => r.index)).toEqual([0, 2, 3, 7]);
  });

  it('keeps the gap on both sides of a page that had no rows', () => {
    expect(repair([row(1, 0), row(3, 4)], [2], [row(2, 0)]).map(r => r.index)).toEqual([0, 4, 8]);
    // The first chunk of the document was lost.
    expect(repair([row(2, 1), row(3, 2)], [1], [row(1, 0)]).map(r => r.index)).toEqual([1, 3, 4]);
  });

  it('keeps the gap when a cleared page gets no chunk', () => {
    const old = [row(1, 0), row(2, 1), row(3, 4), row(4, 5)];
    expect(repair(old, [2, 4], [row(4, 0)]).map(r => r.index)).toEqual([0, 3, 4]);
  });

  it('makes repeated numbers single, but joins nothing that was in the wrong order', () => {
    // An older repair numbered page 2 from 0.
    const old = [row(1, 0), row(1, 1), row(2, 0), row(2, 1), row(3, 4), row(4, 5)];
    expect(repair(old, [4], [row(4, 0), row(4, 1)]).map(r => r.index)).toEqual([0, 1, 3, 4, 7, 8, 9]);
  });

  it('puts second readings after all other chunks', () => {
    const old = [...fullIngest(2, 2, 2), row(1, 6, true)];
    const fresh = [row(2, 0), row(2, 1), row(2, 2), row(2, 3, true), row(2, 4, true)];
    expect(repair(old, [2], fresh)).toEqual([...fullIngest(2, 3, 2), row(1, 7, true), row(2, 8, true), row(2, 9, true)]);
  });
});
