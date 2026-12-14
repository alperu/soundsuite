import os from 'os';

/**
 * Caps the thread pools of native addons before they start.
 *
 * pdfdown (Rust, via napi) runs all extraction on rayon's global pool, which
 * starts one thread per CPU the process can see and reads RAYON_NUM_THREADS
 * once, on first use. On a 112-CPU host with no container CPU limit, one
 * re-index filled every core and took the host down (2026-12-14). Every
 * parsing worker shares that one pool, so a small fixed size is enough.
 *
 * An explicit RAYON_NUM_THREADS (for example from docker compose) always wins.
 * Call this before the first pdfdown call; later calls change nothing.
 */
export const RAYON_MIN_THREADS = 2;
export const RAYON_MAX_THREADS = 8;

export function defaultRayonThreads(cpus: number): number {
  const quarter = Math.floor(cpus / 4);
  return Math.min(RAYON_MAX_THREADS, Math.max(RAYON_MIN_THREADS, quarter));
}

export function applyNativeThreadDefaults(
  env: Record<string, string | undefined> = process.env,
  cpus: number = os.availableParallelism(),
): void {
  const set = env.RAYON_NUM_THREADS?.trim();
  if (set && /^[1-9]\d*$/.test(set)) return;
  env.RAYON_NUM_THREADS = String(defaultRayonThreads(cpus));
}
