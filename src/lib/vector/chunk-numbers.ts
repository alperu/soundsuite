/**
 * Chunk numbers for a page repair (docs/tasks/52).
 *
 * The quote check joins two chunks when their numbers follow each other
 * (`mcp/page-text.ts`). So new chunks take the place of the old ones, and the
 * rows of later pages move. A gap between two old rows can mean a lost chunk.
 * It stays a gap.
 */

export interface NumberedRow {
  page: number;
  index: number;
  /** A second reading of a page (`page_ocr`). These come after all other chunks. */
  copy: boolean;
}

interface Span { first: number; last: number }

function spansByPage(rows: NumberedRow[]): Map<number, Span> {
  const spans = new Map<number, Span>();
  for (const { page, index } of rows) {
    const span = spans.get(page);
    spans.set(page, span
      ? { first: Math.min(span.first, index), last: Math.max(span.last, index) }
      : { first: index, last: index });
  }
  return spans;
}

/** Numbers missing between two old pages. Numbers that go back say nothing: count one. */
const gapBetween = (last: number, first: number | undefined) =>
  first === undefined ? 0 : first > last ? first - last - 1 : 1;

/**
 * @param old     all page rows of the document before the repair, no exhibit rows
 * @param cleared pages whose old rows go away
 * @param fresh   the new page chunks, numbered within the repair
 * @returns the number of each old row (undefined: its page is cleared) and of each fresh chunk
 */
export function planChunkNumbers(old: NumberedRow[], cleared: ReadonlySet<number>, fresh: NumberedRow[]): {
  old: Array<number | undefined>;
  fresh: number[];
} {
  const freshNumbers: number[] = new Array(fresh.length);
  const oldNumbers: Array<number | undefined> = new Array(old.length).fill(undefined);
  let next = 0;
  /** The last old number before this page. The numbers of a full ingest start at 0. */
  let last = -1;
  for (const copy of [false, true]) {
    const oldSpans = spansByPage(old.filter(r => r.copy === copy));
    const freshSpans = spansByPage(fresh.filter(r => r.copy === copy));
    const oldPages = [...oldSpans.keys()].sort((a, b) => a - b);
    const pages = [...new Set([...oldPages, ...freshSpans.keys()])].sort((a, b) => a - b);
    let gap = 0;
    const place = (rows: NumberedRow[], page: number, span: Span, numbers: Array<number | undefined>) => {
      rows.forEach((r, i) => {
        if (r.copy === copy && r.page === page) numbers[i] = next + r.index - span.first;
      });
      next += span.last - span.first + 1;
    };
    for (const page of pages) {
      const before = oldSpans.get(page);
      const after = freshSpans.get(page);
      gap += gapBetween(last, (before ?? oldSpans.get(oldPages.find(p => p > page)!))?.first);
      if (before) last = before.last;
      const stays = before && !cleared.has(page);
      if (!stays && !after) continue;
      next += gap;
      gap = 0;
      if (stays) place(old, page, before, oldNumbers);
      if (after) place(fresh, page, after, freshNumbers);
    }
  }
  return { old: oldNumbers, fresh: freshNumbers };
}
