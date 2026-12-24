/**
 * Readiness backfill — score already-INDEXED documents that predate the
 * readiness feature (or rescore with force=true).
 *
 * Live ingestion scores from PageCache before it is cleared; for indexed
 * documents that data is gone. This endpoint reconstructs per-page signals
 * from what survives:
 *   - PageCache rows, when they exist (e.g. after reindex-pages) — the
 *     accurate path with OCR provenance.
 *   - Otherwise the LanceDB chunk text grouped by page_number — an
 *     estimate flagged with a BACKFILL_ESTIMATE warning (no OCR
 *     provenance, density measured on indexed text rather than raw
 *     extraction).
 *
 * GET  — count + preview of candidate documents.
 * POST — run the backfill. Body: { caseId?, documentIds?, force?, limit? }.
 */

import { NextRequest, NextResponse } from 'next/server';
import * as lancedb from '@lancedb/lancedb';
import { prisma } from '@/lib/db/prisma';
import { getConfig } from '@/lib/db/config';
import { createLogger } from '@/lib/logger';
import { splitContextLine } from '@/lib/ingestion/context-line';
import { collectSignals } from '@/lib/ingestion/readiness/collect';
import { computeReadiness } from '@/lib/ingestion/readiness/score';
import { READINESS_MODEL_VERSION } from '@/lib/ingestion/readiness/types';
import type { VerificationResult } from '@/lib/ingestion/indexing-verifier';
import { requireAdminApiAccess } from '@/lib/api/route-guard';
import { lancedbPath } from '@/lib/profiles';
import { scheduleIndexUpdate } from '@/lib/vector/index-update';

const logger = createLogger('ReadinessBackfill');

const TABLE_NAME = process.env.LANCEDB_TABLE || 'chunks';
const DEFAULT_LIMIT = 200;

interface CandidateWhere {
  status: string;
  OR?: Array<Record<string, unknown>>;
  caseId?: string;
  id?: { in: string[] };
}

function candidateWhere(opts: { caseId?: string; documentIds?: string[]; force?: boolean }): CandidateWhere {
  const where: CandidateWhere = { status: 'INDEXED' };
  // Without force, select documents that are unscored OR scored by an older
  // model version — the model-version bump drives the migration.
  if (!opts.force) {
    where.OR = [
      { readinessScore: null },
      { readinessModelVersion: null },
      { readinessModelVersion: { not: READINESS_MODEL_VERSION } },
    ];
  }
  if (opts.caseId) where.caseId = opts.caseId;
  if (opts.documentIds?.length) where.id = { in: opts.documentIds };
  return where;
}

export async function GET(req: NextRequest) {
  const denied = await requireAdminApiAccess(req, 'readiness-backfill');
  if (denied) return denied;

  try {
    const caseId = req.nextUrl.searchParams.get('caseId') || undefined;
    const force = req.nextUrl.searchParams.get('force') === 'true';
    const where = candidateWhere({ caseId, force });
    const candidates = await prisma.document.count({ where });
    const preview = await prisma.document.findMany({
      where,
      select: { id: true, fileName: true, pageCount: true, documentType: true },
      take: 10,
      orderBy: { createdAt: 'desc' },
    });
    return NextResponse.json({ candidates, preview });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const denied = await requireAdminApiAccess(req, 'readiness-backfill');
  if (denied) return denied;

  try {
    const body = (await req.json().catch(() => ({}))) as {
      caseId?: string;
      documentIds?: string[];
      force?: boolean;
      limit?: number;
      /** Include full raw signals per result (e.g. complete glyph page list) — for repair tooling. */
      includeSignals?: boolean;
    };
    const limit = Math.min(Math.max(1, body.limit ?? DEFAULT_LIMIT), 1000);
    const config = await getConfig();
    const ocrThreshold = config.ocrThreshold ?? 50;

    const docs = await prisma.document.findMany({
      where: candidateWhere(body),
      select: { id: true, fileName: true, pageCount: true, documentType: true },
      take: limit,
      orderBy: { createdAt: 'desc' },
    });

    if (docs.length === 0) {
      return NextResponse.json({ scored: 0, skipped: 0, results: [] });
    }

    // One LanceDB connection for the whole run.
    let table: Awaited<ReturnType<Awaited<ReturnType<typeof lancedb.connect>>['openTable']>> | null = null;
    let hasScoreColumn = false;
    try {
      const db = await lancedb.connect(lancedbPath());
      if ((await db.tableNames()).includes(TABLE_NAME)) {
        table = await db.openTable(TABLE_NAME);
        const schema = await table.schema();
        hasScoreColumn = schema.fields.some((f: { name: string }) => f.name === 'readiness_score');
        if (!hasScoreColumn) {
          try {
            await table.addColumns([{ name: 'readiness_score', valueSql: '-1' }]);
            hasScoreColumn = true;
            logger.info('Added readiness_score column to LanceDB chunks table');
          } catch (err) {
            logger.warn('Could not add readiness_score column — chunk stamping skipped', {
              error: (err as Error).message,
            });
          }
        }
      }
    } catch (err) {
      logger.warn('LanceDB unavailable for backfill — PageCache-only scoring', {
        error: (err as Error).message,
      });
    }

    const results: Array<{ id: string; fileName: string; score: number; band: string; estimated: boolean; signals?: unknown }> = [];
    const skipped: Array<{ id: string; fileName: string; reason: string }> = [];

    for (const doc of docs) {
      try {
        // Per-page chunk data from LanceDB.
        const pageText = new Map<number, string>();
        const chunkCountByPage = new Map<number, number>();
        let chunkCount = 0;
        if (table) {
          const escapedDocId = doc.id.replace(/'/g, "''");
          const rows = await table
            .query()
            .select(['page_number', 'text'])
            .where(`document_id = '${escapedDocId}'`)
            .toArray();
          chunkCount = rows.length;
          for (const row of rows) {
            const p = row.page_number as number;
            if (!Number.isFinite(p) || p < 1) continue;
            chunkCountByPage.set(p, (chunkCountByPage.get(p) ?? 0) + 1);
            // Strip the injected context header ("[Case: ... | Filing: ...]")
            // — it's an indexing artifact repeated in every chunk and skews
            // the repetition/entropy detectors.
            const text = splitContextLine((row.text as string) || '').page;
            pageText.set(p, (pageText.get(p) ?? '') + text + '\n');
          }
        }

        // PageCache rows (survive only for docs touched by reindex-pages etc.).
        const cacheRows: Array<{ pageNumber: number; text: string; textDensity: number; source: string; confidence: number | null }> =
          await (prisma as any).pageCache.findMany({
            where: { documentId: doc.id },
            select: { pageNumber: true, text: true, textDensity: true, source: true, confidence: true },
          });

        const pageCount = doc.pageCount || Math.max(0, ...pageText.keys(), ...cacheRows.map((r) => r.pageNumber));
        if (pageCount === 0) {
          skipped.push({ id: doc.id, fileName: doc.fileName, reason: 'no pageCount and no chunks' });
          continue;
        }

        // Merge sources per page: PageCache rows carry real provenance
        // (source='ocr' exempts a page from the glyph detector) and raw
        // extraction density — use them wherever they exist, and fall back
        // to chunk-reconstructed text for the remaining pages. A doc counts
        // as fully "accurate" only when PageCache covers at least half of it.
        const usePageCache = cacheRows.length >= Math.max(1, Math.floor(pageCount / 2));
        const pages: VerificationResult['pages'] = [];
        const seenPages = new Set<number>();
        for (const r of cacheRows) {
          seenPages.add(r.pageNumber);
          pages.push({
            pageNumber: r.pageNumber,
            text: r.text,
            textDensity: r.textDensity,
            // 'empty' (ink-verified blank) and 'image-only' (ink, but OCR
            // genuinely found no text) must both survive the merge — mapping
            // either to 'extract' turns a page nothing can fix into a
            // penalized gap, and erases the mark that keeps the document out
            // of the PARTIAL badge. Same class of silent rewrite as
            // RUNTIME_VALUES dropping docker-model-runner rows.
            source: r.source === 'ocr' ? 'ocr'
              : r.source === 'empty' ? 'empty'
              : r.source === 'image-only' ? 'image-only'
              : 'extract',
            confidence: r.confidence,
          });
        }
        for (const [pageNumber, text] of pageText.entries()) {
          if (seenPages.has(pageNumber)) continue;
          pages.push({
            pageNumber,
            text,
            textDensity: text.trim().length,
            source: 'extract' as const,
            confidence: null,
          });
        }

        const withText = new Set(pages.filter((p) => p.text.trim().length > 0).map((p) => p.pageNumber));
        const blankSet = new Set(pages.filter((p) => p.source === 'empty' || p.source === 'image-only').map((p) => p.pageNumber));
        const gapPages: number[] = [];
        for (let p = 1; p <= pageCount; p++) {
          if (!withText.has(p) && !blankSet.has(p)) gapPages.push(p);
        }

        const verification: VerificationResult = {
          totalPages: pageCount,
          pagesWithText: withText.size,
          pagesWithoutText: gapPages.length,
          ocrPages: pages.filter((p) => p.source === 'ocr').length,
          gapPages,
          blankPages: Array.from(blankSet).sort((a, b) => a - b),
          totalChunksIndexed: chunkCount,
          warnings: [],
          pages,
        };

        const estimated = !usePageCache;
        const signals = collectSignals({ verification, chunkCount, renderFailedCount: 0, ocrThreshold, documentType: doc.documentType });
        // Chunk-derived gaps are unverifiable — suppress the missing-page
        // penalty on the estimate path (warning retained).
        signals.estimatedGaps = estimated;
        const readiness = computeReadiness(signals);
        if (estimated) {
          readiness.warnings.unshift({
            code: 'BACKFILL_ESTIMATE',
            severity: 'info',
            detail:
              'Scored by backfill from indexed chunks — OCR provenance unavailable; reprocess the document for an exact score.',
          });
        }

        await prisma.document.update({
          where: { id: doc.id },
          data: {
            readinessScore: readiness.score,
            readinessBand: readiness.band,
            readinessWarnings: JSON.stringify(readiness.warnings),
            readinessScoredAt: new Date(),
            readinessModelVersion: READINESS_MODEL_VERSION,
          },
        });

        // Per-page scores: persist PageScore rows and stamp each chunk with
        // its page's score (bucketed by score value — a handful of updates
        // per document instead of one per page).
        try {
          const { computePageScores } = await import('@/lib/ingestion/readiness/page-score');
          const pageScores = computePageScores({
            pages,
            totalPages: pageCount,
            glyphPages: new Set(signals.glyphArtifactPages),
            chunkCountByPage,
            estimated,
          });
          await (prisma as any).pageScore.deleteMany({ where: { documentId: doc.id } });
          await (prisma as any).pageScore.createMany({
            data: pageScores.map((p) => ({
              documentId: doc.id,
              pageNumber: p.pageNumber,
              score: p.score,
              band: p.band,
              pageClass: p.pageClass,
              flags: JSON.stringify(p.flags),
              textDensity: p.textDensity,
              source: p.source,
              confidence: p.confidence,
              chunkCount: p.chunkCount,
            })),
          });

          if (table && hasScoreColumn) {
            const escapedDocId = doc.id.replace(/'/g, "''");
            const byScore = new Map<number, number[]>();
            for (const p of pageScores) {
              if (p.pageClass === 'blank') continue;
              const list = byScore.get(p.score) ?? [];
              list.push(p.pageNumber);
              byScore.set(p.score, list);
            }
            const IN_CHUNK = 500;
            for (const [score, nums] of byScore) {
              for (let i = 0; i < nums.length; i += IN_CHUNK) {
                await table.update({
                  where: `document_id = '${escapedDocId}' AND page_number IN (${nums.slice(i, i + IN_CHUNK).join(', ')})`,
                  values: { readiness_score: score },
                });
              }
            }
          }
        } catch (err) {
          logger.warn('Per-page scoring/stamp failed', { documentId: doc.id, error: (err as Error).message });
        }
        results.push({
          id: doc.id,
          fileName: doc.fileName,
          score: readiness.score,
          band: readiness.band,
          estimated,
          ...(body.includeSignals ? { signals } : {}),
        });
      } catch (err) {
        skipped.push({ id: doc.id, fileName: doc.fileName, reason: (err as Error).message });
      }
    }

    const bands = results.reduce<Record<string, number>>((acc, r) => {
      acc[r.band] = (acc[r.band] ?? 0) + 1;
      return acc;
    }, {});
    logger.info('Readiness backfill complete', { scored: results.length, skipped: skipped.length, bands });

    scheduleIndexUpdate(); // an update takes the changed rows out of the keyword index
    return NextResponse.json({ scored: results.length, skippedCount: skipped.length, bands, results, skipped });
  } catch (err) {
    logger.error('Readiness backfill failed', { error: (err as Error).message });
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
