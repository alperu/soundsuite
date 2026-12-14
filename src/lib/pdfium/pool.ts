import os from 'os';
import path from 'path';
import { Worker } from 'worker_threads';
import { createLogger } from '../logger';

/**
 * A small pool of worker threads running PDFium (WebAssembly). PDFium calls
 * are synchronous, so running them on the main thread would stall HTTP and
 * MCP requests for seconds on a large document. Task 61-03.
 *
 * The worker is a plain ESM file outside the Next.js bundle:
 * native-workers/pdfium-worker.mjs (copied into the Docker image).
 */
const logger = createLogger('PdfiumPool');

export const PDFIUM_WORKER_PATH = path.join(process.cwd(), 'native-workers', 'pdfium-worker.mjs');

export type PdfiumOp = 'info' | 'text' | 'imagePages' | 'images' | 'render';

export class PdfiumError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = 'PdfiumError';
  }
}

interface Slot {
  worker: Worker;
  pending: Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>;
}

export function defaultPoolSize(cpus: number = os.availableParallelism()): number {
  const fromEnv = Number(process.env.PDFIUM_THREADS);
  if (Number.isInteger(fromEnv) && fromEnv > 0) return fromEnv;
  return Math.max(1, Math.min(4, Math.floor(cpus / 4)));
}

class PdfiumPool {
  private slots: Slot[] = [];
  private nextId = 1;

  constructor(private readonly size: number) {}

  private spawn(index: number): Slot {
    const worker = new Worker(PDFIUM_WORKER_PATH);
    const slot: Slot = { worker, pending: new Map() };
    worker.on('message', (msg: { id: number; ok?: unknown; error?: { message: string; code?: string } }) => {
      const p = slot.pending.get(msg.id);
      if (!p) return;
      slot.pending.delete(msg.id);
      if (msg.error) p.reject(new PdfiumError(msg.error.message, msg.error.code));
      else p.resolve(msg.ok);
    });
    const fail = (reason: string) => {
      for (const p of slot.pending.values()) p.reject(new PdfiumError(`PDFium worker ${reason}`));
      slot.pending.clear();
      if (this.slots[index] === slot) this.slots[index] = undefined as unknown as Slot;
    };
    worker.on('error', (err) => { logger.error('PDFium worker crashed', { error: err.message }); fail(`crashed: ${err.message}`); });
    worker.on('exit', (code) => { if (code !== 0) fail(`exited with code ${code}`); });
    worker.unref();
    this.slots[index] = slot;
    return slot;
  }

  /** The live slot with the fewest pending requests; dead slots are respawned. */
  private pick(): Slot {
    let best: Slot | undefined;
    for (let i = 0; i < this.size; i++) {
      const slot = this.slots[i] ?? this.spawn(i);
      if (!best || slot.pending.size < best.pending.size) best = slot;
    }
    return best!;
  }

  call<T>(op: PdfiumOp, file: string, extra: Record<string, unknown> = {}): Promise<T> {
    const slot = this.pick();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      slot.pending.set(id, { resolve, reject });
      slot.worker.ref();
      slot.worker.postMessage({ id, op, file, ...extra });
    }).finally(() => {
      if (slot.pending.size === 0) slot.worker.unref();
    });
  }

  async destroy(): Promise<void> {
    const slots = this.slots.filter(Boolean);
    this.slots = [];
    await Promise.all(slots.map((s) => s.worker.terminate()));
  }
}

let pool: PdfiumPool | null = null;

/** Run one PDFium job on a worker thread. */
export function pdfiumCall<T>(op: PdfiumOp, file: string, extra?: Record<string, unknown>): Promise<T> {
  pool ??= new PdfiumPool(defaultPoolSize());
  return pool.call<T>(op, file, extra);
}

/** Stop all PDFium workers (tests, shutdown). */
export async function destroyPdfiumPool(): Promise<void> {
  const p = pool;
  pool = null;
  await p?.destroy();
}
