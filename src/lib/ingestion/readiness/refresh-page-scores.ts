/**
 * Write the PageScore rows of some pages again, after a page repair (docs/tasks/96).
 * Ingest writes them for the whole document. Without this, a repaired page keeps the
 * figures it had when it had no chunk.
 */

import { detectGlyphArtifacts } from './detectors';
import { computePageScores } from './page-score';
import type { PageTextLike } from './types';

interface RefreshDatabase {
  pageCache: { findMany: (args: any) => Promise<PageTextLike[]> };
  pageScore: { upsert: (args: any) => Promise<unknown> };
}

export async function refreshPageScores({ database, store, documentId, pages }: {
  database: RefreshDatabase;
  /** The table after the repair. Rows that the repair kept count too. */
  store: { chunkPages(filter: Record<string, unknown>): Promise<number[]> };
  documentId: string;
  pages: number[];
}): Promise<void> {
  const rows = await database.pageCache.findMany({
    where: { documentId, pageNumber: { in: pages } },
    select: { pageNumber: true, text: true, textDensity: true, source: true, confidence: true },
  });
  const chunkCountByPage = new Map<number, number>();
  for (const page of await store.chunkPages({ documentId, pages })) {
    chunkCountByPage.set(page, (chunkCountByPage.get(page) ?? 0) + 1);
  }

  const repaired = new Set(rows.map((r) => r.pageNumber));
  const scores = computePageScores({
    pages: rows,
    totalPages: Math.max(0, ...repaired),
    glyphPages: new Set(detectGlyphArtifacts(rows).pages),
    chunkCountByPage,
  });
  for (const { pageNumber, flags, ...score } of scores) {
    if (!repaired.has(pageNumber)) continue;
    const data = { ...score, flags: JSON.stringify(flags), scoredAt: new Date() };
    await database.pageScore.upsert({
      where: { documentId_pageNumber: { documentId, pageNumber } },
      create: { documentId, pageNumber, ...data },
      update: data,
    });
  }
}
