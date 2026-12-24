/** How much of the chunk table the keyword index covers (docs/tasks/84). */

import type * as lancedb from '@lancedb/lancedb';

/** What a table version holds, and how much of it the keyword index covers. */
export interface TableState {
  version: number;
  /** Rows in and outside the keyword index. `null` when the table has no such index. */
  indexedRows: number | null;
  unindexedRows: number | null;
}

/** Rows in and outside the keyword index, or `null` when there is no such index. */
export async function readKeywordIndexRows(
  table: lancedb.Table,
): Promise<{ indexed: number; unindexed: number } | null> {
  const index = (await table.listIndices()).find((i) => i.columns?.includes('text'));
  const stats = index && (await table.indexStats(index.name));
  return stats ? { indexed: stats.numIndexedRows, unindexed: stats.numUnindexedRows } : null;
}

/** What to tell a caller whose keyword search may have missed rows, or `null`. */
export function keywordIndexGap(state: TableState | null | undefined): string | null {
  if (!state?.unindexedRows) return null;
  const outside = state.unindexedRows.toLocaleString('en-US');
  const all = (state.unindexedRows + (state.indexedRows ?? 0)).toLocaleString('en-US');
  return (
    `${outside} of ${all} chunks are not in the keyword index yet. This search may have ` +
    'missed matches in them, so the answer is not complete.'
  );
}
