/**
 * Brings the keyword index up to date after an ingest run or a page repair
 * (docs/tasks/84).
 *
 * One update rewrites the table, so it must not run after each document. Every
 * writer asks for one. The update starts when nobody asked for `QUIET_MS` and no
 * document waits or is in progress. A run longer than `MAX_WAIT_MS` gets one
 * update on the way, and a stuck document cannot stop it for ever.
 */

import { prisma } from '@/lib/db/prisma';
import { createLogger } from '@/lib/logger';
import { lancedbPath } from '@/lib/profiles';

const logger = createLogger('IndexUpdate');

export const QUIET_MS = 30_000;
export const MAX_WAIT_MS = 60 * 60_000;
const IN_PROGRESS = ['QUEUED', 'PROCESSING', 'FIXING_PARTIAL'];

interface Pending {
  since: number;
  timer: ReturnType<typeof setTimeout>;
}

/** On globalThis: the routes and the workers may load their own copy of this module. */
const holder = globalThis as unknown as { __ssIndexUpdates?: Map<string, Pending> };
const pending = (holder.__ssIndexUpdates ??= new Map());

/** Ask for an update of the active profile's store. Returns at once. */
export function scheduleIndexUpdate(): void {
  const dbPath = lancedbPath();
  arm(dbPath, pending.get(dbPath)?.since ?? Date.now());
}

function arm(dbPath: string, since: number): void {
  clearTimeout(pending.get(dbPath)?.timer);
  const timer = setTimeout(() => void run(dbPath, since), QUIET_MS);
  timer.unref?.();
  pending.set(dbPath, { since, timer });
}

async function run(dbPath: string, since: number): Promise<void> {
  const mine = pending.get(dbPath)?.timer;
  try {
    if (Date.now() - since < MAX_WAIT_MS) {
      const waiting = await prisma.document.count({ where: { status: { in: IN_PROGRESS } } });
      if (waiting > 0) return arm(dbPath, since);
    }
    // Loaded here, so a route that only asks does not load LanceDB.
    const { VectorStore } = await import('./vector-store');
    const store = new VectorStore({ dbPath, tableName: process.env.LANCEDB_TABLE || 'chunks' });
    await store.initialize();
    const result = await store.optimizeIndex();
    await store.close();
    // A failed try leaves its files on disk, so the long wait starts again.
    if (result === 'busy') return arm(dbPath, Date.now());
  } catch (error) {
    // The next ingest run asks again. Until then the search tools say how many
    // rows the index does not cover.
    logger.warn('Keyword index update failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (pending.get(dbPath)?.timer === mine) pending.delete(dbPath);
}
