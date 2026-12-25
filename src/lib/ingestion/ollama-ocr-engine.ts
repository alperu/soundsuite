/**
 * OllamaOCREngine — OCR via Ollama vision models (e.g. olmOCR-2).
 *
 * Sends page images as base64 to a remote Ollama server running a vision
 * model and extracts text. Designed for GPU-accelerated OCR on machines
 * with NVIDIA GPUs (e.g. A6000 48 GB).
 */

import { IOCREngine, ITaskOCREngine, OcrTask, OCRResult } from './ocr-engine';
import { createLogger } from '../logger';
import { OcrNotReadyError } from './errors';
import { NoGpuReadyEndpointError } from '@/lib/gpu/errors';
import { ocrModelCaps, type OcrModelCaps } from '@/lib/gpu/ocr-model-caps';
import { assessOcrOutput } from './ocr-quality-gate';

const logger = createLogger('OllamaOCR');

export interface OllamaOCRConfig {
  host: string;   // e.g. http://10.10.20.5:11434
  model: string;  // e.g. richardyoung/olmocr2:7b-q8
  useOrchestrator?: boolean; // resolve host per-request via fleet-router
  /**
   * Per-attempt request timeout in ms. Default 90 000 — measured latencies
   * (docs/TODO-ocr-speedups.md): median 30–40 s, cold model loads 30–60 s.
   * Do not lower below cold-load range unless a host-health watchdog
   * guarantees the model is resident.
   */
  timeoutMs?: number;
}

/**
 * Instruction prompt for general vision models (minicpm-v, olmOCR,
 * llama3.2-vision). Fixed-task recognizers (PaddleOCR-VL) instead get their
 * task prompt (e.g. "OCR:") from ocrModelCaps — a free-form instruction is
 * meaningless input to them.
 */
const OCR_PROMPT = `OCR this document page. Output only the raw text. No commentary. Preserve paragraph breaks. For tables use | delimiters. Stop when all text is extracted.`;

const MAX_RETRIES = 3;
const DEFAULT_TIMEOUT_MS = 90_000;

/** Ollama's abort when the model emits the same token too many times. */
const LOOP_ERROR_RE = /token repeat limit/i;

/**
 * What to try when the model loops on a page (bug 2026-12-14). At
 * temperature 0 an identical request loops identically, so retrying it is
 * wasted. Measured on real loop pages: the image at 60 % width read cleanly
 * on every page that looped; repeat_penalty 1.3 also broke loops but cut one
 * normal page to 9 characters, so it goes second. Every output still passes
 * the quality gate.
 */
interface OcrBackup { name: string; scale?: number; options?: Record<string, number> }

const LOOP_BACKUPS: ReadonlyArray<OcrBackup> = [
  { name: 'downscale-0.6', scale: 0.6 },
  { name: 'repeat-penalty-1.3', options: { repeat_penalty: 1.3, repeat_last_n: 256 } },
];

/**
 * What to try when the server stops early (bug 2026-12-24): HTTP 200 with
 * `done: false`, no `done_reason`, and only the first part of the page. Seen on
 * Ollama 0.34.0 and 0.34.1, not on 0.40.5. The same image is cut at the same
 * place every time, so an identical retry is wasted. Measured on two real cut
 * pages: 95 % and 80 % width read both in full; 60 % width was cut on both, and
 * repeat_penalty 1.3 on one, so those go last.
 */
const CUT_BACKUPS: ReadonlyArray<OcrBackup> = [
  { name: 'downscale-0.95', scale: 0.95 },
  { name: 'downscale-0.8', scale: 0.8 },
  ...LOOP_BACKUPS,
];

/** 'length' = the answer reached num_predict; 'stopped-early' = no end marker. */
type CutReason = 'stopped-early' | 'length';

function cutReason(result: { done?: boolean; done_reason?: string }): CutReason | null {
  if (result.done === false) return 'stopped-early';
  return result.done_reason === 'length' ? 'length' : null;
}

/**
 * The part of a cut answer worth keeping, or '' for none. Only plain page text
 * is kept: a cut table looks complete and is wrong, which is worse than none.
 */
function usableCutText(text: string, task: OcrTask): string {
  if (task !== 'ocr') return '';
  const quality = assessOcrOutput(text, { task });
  return quality.ok ? text : (quality.salvagedText ?? '');
}

function cutResult(kept: string, reason: CutReason, fullLength: number): OCRResult {
  const rejectionReasons = [`cut-off:${reason}`];
  return kept
    ? { text: kept, confidence: 1.0, salvaged: true, truncated: true, salvagedFromLength: fullLength, rejectionReasons }
    : { text: '', confidence: 0, rejected: true, rejectionReasons, rejectedTextLength: fullLength };
}

class OcrLoopError extends Error {
  constructor(message: string) { super(message); this.name = 'OcrLoopError'; }
}

async function downscale(image: Buffer, scale: number): Promise<Buffer | null> {
  try {
    const sharp = (await import('sharp')).default;
    const meta = await sharp(image).metadata();
    if (!meta.width) return null;
    return await sharp(image).resize({ width: Math.max(1, Math.round(meta.width * scale)) }).png().toBuffer();
  } catch {
    return null;
  }
}
const BASE_DELAY_MS = 3_000;
const MAX_JITTER_MS = 1_000; // random jitter added to each retry delay


/**
 * Capture directory for rejected OCR output, or null when capture is off.
 *
 * Gated on the DIRECTORY EXISTING rather than an env var, deliberately: an
 * env var needs a process restart, and the one time you want to capture a
 * rejection is while a long repair is already running. `mkdir -p
 * data/ocr-captures` turns it on, deleting the directory turns it off.
 *
 * PRIVACY: what lands here is verbatim OCR of real litigation pages — party
 * names, account numbers, form data. `/data` is gitignored (.gitignore:43)
 * and these files MUST NOT be committed or pasted into docs, tests or commit
 * messages. Tests that replay one take its path from an env var and skip when
 * unset, which is the pattern CLAUDE.md already requires for real PDFs.
 */
function rejectCaptureDir(): string | null {
  try {
    const dir = process.env.OCR_REJECT_CAPTURE_DIR
      ?? (require('@/lib/profiles/registry') as typeof import('@/lib/profiles/registry')).activeProfile().ocrCaptures;
    return require('fs').existsSync(dir) ? dir : null;
  } catch {
    return null;
  }
}

/** Write one rejected output plus the metadata needed to replay the gate. */
function captureRejectedOutput(
  dir: string,
  meta: { model: string; task: string; reasons: string[]; salvageDeclined?: string; textLength: number },
  text: string,
): void {
  try {
    const fs = require('fs');
    const path = require('path');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const slug = meta.reasons.join('+').replace(/[^a-z-]/gi, '') || 'unknown';
    const base = path.join(dir, `${stamp}_${meta.task}_${slug}`);
    fs.writeFileSync(`${base}.txt`, text, 'utf8');
    fs.writeFileSync(`${base}.json`, JSON.stringify({
      ...meta,
      lineCount: text.split('\n').length,
      capturedAt: new Date().toISOString(),
    }, null, 2), 'utf8');
    logger.warn('Captured a rejected OCR output for replay', { file: `${base}.txt`, ...meta });
  } catch (err) {
    // Capture is a debugging aid; never let it affect OCR.
    logger.warn('Failed to capture rejected OCR output', { error: (err as Error).message });
  }
}

export class OllamaOCREngine implements ITaskOCREngine {
  private host: string;
  private model: string;
  private caps: OcrModelCaps;
  private useOrchestrator: boolean;
  private timeoutMs: number;
  private lastResolvedHost: string | null = null;
  private lastPreflight: { host: string; ok: boolean; at: number; error?: string } | null = null;
  private static PREFLIGHT_OK_TTL_MS = 5_000;
  private static PREFLIGHT_FAIL_TTL_MS = 2_000;
  private static PREFLIGHT_TIMEOUT_MS = 1_500;

  private async preflight(host: string): Promise<{ ok: boolean; error?: string }> {
    const now = Date.now();
    const cached = this.lastPreflight;
    if (cached && cached.host === host) {
      const ttl = cached.ok
        ? OllamaOCREngine.PREFLIGHT_OK_TTL_MS
        : OllamaOCREngine.PREFLIGHT_FAIL_TTL_MS;
      if (now - cached.at < ttl) return { ok: cached.ok, error: cached.error };
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), OllamaOCREngine.PREFLIGHT_TIMEOUT_MS);
    try {
      const res = await fetch(`${host}/api/tags`, { signal: ctrl.signal });
      if (!res.ok) {
        const result = { ok: false, error: `HTTP ${res.status}` };
        this.lastPreflight = { host, at: now, ...result };
        return result;
      }
      const data: any = await res.json().catch(() => ({ models: [] }));
      // Ollama's /api/tags returns names with an explicit tag suffix
      // (e.g. "minicpm-v:latest"). Configured model often omits the tag.
      // Treat bare "name" as equivalent to "name:latest" and accept any
      // tag of the requested model.
      const wanted = this.model.includes(':') ? this.model : `${this.model}:latest`;
      const wantedBase = this.model.split(':')[0];
      const matches = (s: unknown): boolean => {
        if (typeof s !== 'string') return false;
        if (s === this.model || s === wanted) return true;
        // Accept any tag of the requested base name.
        return s.split(':')[0] === wantedBase;
      };
      const has = Array.isArray(data?.models)
        && data.models.some((m: any) => matches(m?.name) || matches(m?.model));
      if (!has) {
        const result = { ok: false, error: `model "${this.model}" not pulled on ${host}` };
        this.lastPreflight = { host, at: now, ...result };
        return result;
      }
      this.lastPreflight = { host, at: now, ok: true };
      return { ok: true };
    } catch (err) {
      const msg = (err as Error).name === 'AbortError'
        ? `preflight timeout after ${OllamaOCREngine.PREFLIGHT_TIMEOUT_MS}ms`
        : (err as Error).message;
      this.lastPreflight = { host, at: now, ok: false, error: msg };
      return { ok: false, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  constructor(config: OllamaOCRConfig) {
    this.host = config.host.replace(/\/+$/, '');
    this.model = config.model;
    this.caps = ocrModelCaps(config.model);
    this.useOrchestrator = config.useOrchestrator ?? false;
    this.timeoutMs = (typeof config.timeoutMs === 'number' && Number.isFinite(config.timeoutMs) && config.timeoutMs > 0)
      ? config.timeoutMs
      : DEFAULT_TIMEOUT_MS;
    logger.info('OllamaOCREngine initialized', { host: this.host, model: this.model, orchestrator: this.useOrchestrator, timeoutMs: this.timeoutMs });
  }

  /**
   * Resolve the OCR host — fleet-router per-request if orchestrator enabled,
   * otherwise static config. When orchestrator mode is on, a routing failure
   * (typically NoGpuReadyEndpointError) is propagated as OcrNotReadyError so
   * the worker pauses instead of degrading silently to the static host.
   */
  private async resolveHost(): Promise<{ host: string; sidecarUrl?: string }> {
    if (!this.useOrchestrator) return { host: this.host };
    try {
      const { resolveEndpoint } = await import('@/lib/gpu/fleet-router');
      const ep = await resolveEndpoint('ocr');
      if (this.lastResolvedHost !== ep.host) {
        logger.info('OCR host resolved via fleet-router', { host: ep.host, sidecar: ep.sidecarUrl });
        this.lastResolvedHost = ep.host;
      }
      // sidecarUrl travels with the host because resolveEndpoint() sends
      // /acquire. Returning only the host is what leaked: every OCR call
      // incremented the sidecar's ocr counter and nothing ever released it.
      return { host: ep.host, sidecarUrl: ep.sidecarUrl };
    } catch (err) {
      if (err instanceof NoGpuReadyEndpointError) {
        logger.warn('OCR not GPU-ready — pausing', { reason: err.reason });
        throw new OcrNotReadyError(err.message, err);
      }
      // Other routing errors (no sidecar reachable at all) are also pause-worthy
      // when orchestrator mode is enabled — silently falling back to a static
      // host would just put OCR onto the local CPU, which is the bug we're fixing.
      logger.warn('Fleet router OCR resolve failed', { error: (err as Error).message });
      throw new OcrNotReadyError(`Fleet router resolve failed: ${(err as Error).message}`, err as Error);
    }
  }

  async recognizeImage(imageBuffer: Buffer): Promise<OCRResult> {
    return this.recognizeTask(imageBuffer, 'ocr');
  }

  /**
   * A task is supported when the model is a fixed-task recognizer with a
   * prompt for it. Instruction models (minicpm-v, olmOCR) support only
   * 'ocr' — never synthesize a "describe this table" instruction prompt;
   * a chat VLM confabulates cells and the gate cannot catch fluent
   * fabrication.
   */
  supportsTask(task: OcrTask): boolean {
    if (task === 'ocr') return true;
    return this.caps.promptStyle === 'fixed-task' && !!this.caps.taskPrompts?.[task];
  }

  async recognizeTask(imageBuffer: Buffer, task: OcrTask): Promise<OCRResult> {
    if (!this.supportsTask(task)) {
      throw new Error(`Model ${this.model} does not support OCR task '${task}'`);
    }
    const base64Image = imageBuffer.toString('base64');
    const imageSizeKB = Math.round(imageBuffer.length / 1024);
    let lastError: Error | undefined;
    const { host, sidecarUrl } = await this.resolveHost();
    // resolveEndpoint() above sent /acquire; this must be balanced on EVERY
    // exit from here — preflight failure, retry exhaustion, success — or the
    // sidecar's ocr counter climbs for the life of the process and its idle
    // timer never arms. Mirrors the finally in ollama-embedding-provider.
    try {
    const pf = await this.preflight(host);
    if (!pf.ok) {
      logger.warn('Ollama OCR preflight failed — skipping request', {
        host,
        model: this.model,
        error: pf.error,
      });
      throw new OcrNotReadyError(`Ollama OCR unavailable (${host}, model=${this.model}): ${pf.error}. Ensure Ollama is running and the model is pulled.`);
    }

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      const startTime = Date.now();

      logger.info('Sending image to Ollama for OCR', {
        host,
        model: this.model,
        task,
        imageSizeKB,
        attempt,
      });

      try {
        const response = await fetch(`${host}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(this.timeoutMs),
          body: JSON.stringify({
            model: this.model,
            prompt: this.caps.promptStyle === 'fixed-task'
              ? (this.caps.taskPrompts?.[task] ?? this.caps.fixedTaskPrompt ?? 'OCR:')
              : OCR_PROMPT,
            images: [base64Image],
            stream: false,
            options: {
              temperature: 0,
              num_predict: this.caps.numPredictByTask?.[task] ?? this.caps.numPredict,
            },
          }),
        });

        if (!response.ok) {
          const errorText = await response.text();
          const msg = `Ollama returned ${response.status}: ${errorText}`;
          throw LOOP_ERROR_RE.test(errorText) ? new OcrLoopError(msg) : new Error(msg);
        }

        const result = await response.json();
        const text = (result.response || '').trim();
        const durationMs = Date.now() - startTime;

        const cut = cutReason(result);
        if (cut === 'stopped-early') {
          logger.warn('Ollama stopped before the end of the page — trying the cut backups', {
            host, model: this.model, task, textLength: text.length, durationMs,
          });
          return await this.recover(host, imageBuffer, task, CUT_BACKUPS, text);
        }

        // Quality gate: reject hallucinated garbage (repetition loops,
        // unexpected script, LaTeX recitation, letter soup) instead of
        // indexing it as page text. Empty text downstream = "no OCR text"
        // (page marked empty / ocrFailedCount), which is recoverable;
        // garbage in the vector index is silent search poisoning.
        const quality = assessOcrOutput(text, { task });
        if (!quality.ok) {
          const captureDir = rejectCaptureDir();
          if (captureDir) {
            captureRejectedOutput(captureDir, {
              model: this.model,
              task,
              reasons: quality.reasons,
              salvageDeclined: quality.salvageDeclined,
              textLength: text.length,
            }, text);
          }
        }
        if (!quality.ok && quality.salvagedText) {
          // The model read the page and then degenerated. Keep the part it
          // got right rather than losing the page: the gate has verified
          // this prefix on its own, so nothing unvetted reaches the index.
          logger.warn('Ollama OCR output degenerated — keeping the verified prefix', {
            model: this.model,
            task,
            keptChars: quality.salvagedText.length,
            discardedChars: text.length - quality.salvagedText.length,
            durationMs: Date.now() - startTime,
            reasons: quality.reasons,
          });
          return {
            text: quality.salvagedText,
            confidence: 1.0,
            salvaged: true,
            salvagedFromLength: text.length,
          };
        }
        if (!quality.ok && quality.reasons.includes('repetition-loop')) {
          logger.warn('Ollama OCR output is a repetition loop — trying the loop backups', {
            model: this.model, task, textLength: text.length, durationMs, reasons: quality.reasons,
          });
          return await this.recover(host, imageBuffer, task, LOOP_BACKUPS);
        }
        if (!quality.ok) {
          logger.warn('Ollama OCR output failed quality gate — discarding', {
            model: this.model,
            task,
            textLength: text.length,
            durationMs,
            reasons: quality.reasons,
            // Present only for a pure repetition loop, and the whole point is
            // that "salvage did nothing" must be distinguishable from
            // "salvage never ran".
            salvageDeclined: quality.salvageDeclined,
            lineCount: text.split('\n').length,
            preview: text.slice(0, 120),
          });
          // Say that the output was REJECTED, not that the page has no text.
          // The caller cannot otherwise distinguish this from a blank page,
          // and it mislabelled dense form pages as "image-only" on exactly
          // this signal. See OCRResult.rejected.
          return {
            text: '',
            confidence: 0,
            rejected: true,
            rejectionReasons: quality.reasons,
            rejectedTextLength: text.length,
          };
        }

        if (cut) {
          logger.warn('Ollama OCR answer reached the length limit — the page text is cut', {
            model: this.model, task, textLength: text.length, durationMs,
          });
          return cutResult(usableCutText(text, task), cut, text.length);
        }

        logger.info('Ollama OCR completed', {
          model: this.model,
          task,
          textLength: text.length,
          durationMs,
          attempt,
          totalDuration: result.total_duration ? `${(result.total_duration / 1e9).toFixed(1)}s` : undefined,
        });

        return {
          text,
          confidence: text.length > 0 ? 1.0 : 0,
        };
      } catch (error) {
        if (error instanceof OcrLoopError) {
          logger.warn('Ollama aborted OCR on a token loop — trying the loop backups', {
            host, model: this.model, task, durationMs: Date.now() - startTime,
          });
          return await this.recover(host, imageBuffer, task, LOOP_BACKUPS);
        }
        lastError = error instanceof Error ? error : new Error(String(error));
        const durationMs = Date.now() - startTime;

        // AbortSignal.timeout() aborts with a DOMException named 'TimeoutError'.
        // Distinguish "our client-side limit fired" from a host-side error (5xx,
        // connection refused) — they need opposite operator responses (raise
        // timeoutMs / check model residency vs. fix the Ollama host).
        const timedOut = lastError.name === 'TimeoutError' || lastError.name === 'AbortError';
        if (timedOut) {
          lastError = new Error(`client-side timeout after ${this.timeoutMs}ms (host may be cold-loading the model or overloaded)`);
        }

        logger.warn(`Ollama OCR attempt ${attempt}/${MAX_RETRIES} failed`, {
          host,
          model: this.model,
          durationMs,
          timedOut,
          timeoutMs: this.timeoutMs,
          errorMessage: lastError.message,
        });

        if (attempt < MAX_RETRIES) {
          // Delays fire after attempts 1 and 2 only (MAX_RETRIES=3): 3–4s, 6–7s
          const delay = BASE_DELAY_MS * Math.pow(2, attempt - 1) + Math.random() * MAX_JITTER_MS;
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }
    }

    throw new Error(`OllamaOCR failed after ${MAX_RETRIES} attempts (${host}, model=${this.model}): ${lastError!.message}`);
    } finally {
      if (sidecarUrl) {
        const { releaseEndpoint } = await import('@/lib/gpu/fleet-router');
        releaseEndpoint('ocr', sidecarUrl);
      }
    }
  }

  /**
   * The model looped on this page, or stopped early (then `cutText` is what it
   * returned). Try each backup once; accept the first finished output that
   * passes the quality gate and is not shorter than the text already in hand.
   * If none does, return the longest usable cut text, marked `truncated`. If
   * there is none, return a REJECTED result (no text) — the same outcome as any
   * other quality-gate rejection — rather than throwing: one looping page used
   * to fail its whole document. A non-loop host error throws only when no answer
   * was cut.
   * Runs inside recognizeTask's try, so the lease is still released.
   */
  private async recover(
    host: string,
    imageBuffer: Buffer,
    task: OcrTask,
    backups: ReadonlyArray<OcrBackup>,
    cutText?: string,
  ): Promise<OCRResult> {
    const prompt = this.caps.promptStyle === 'fixed-task'
      ? (this.caps.taskPrompts?.[task] ?? this.caps.fixedTaskPrompt ?? 'OCR:')
      : OCR_PROMPT;
    const tried: string[] = [];
    let cutBy: CutReason | null = cutText === undefined ? null : 'stopped-early';
    let longestCut = cutText?.length ?? 0;
    let kept = cutText ? usableCutText(cutText, task) : '';
    let keptWhole = kept === cutText;
    // A finished answer can also hold less than a cut one: repeat_penalty 1.3
    // cut a normal page to 9 characters, and the gate accepts empty text. A
    // salvaged prefix can still hold some repeats, so it counts for less.
    const losesText = (text: string) => text.length < kept.length * (keptWhole ? 0.9 : 0.5) || (!text && longestCut > 0);
    for (const b of backups) {
      const image = b.scale ? await downscale(imageBuffer, b.scale) : imageBuffer;
      if (!image) continue;
      tried.push(b.name);
      const startTime = Date.now();
      let result: { response?: string; done?: boolean; done_reason?: string };
      try {
        const response = await fetch(`${host}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(this.timeoutMs),
          body: JSON.stringify({
            model: this.model,
            prompt,
            images: [image.toString('base64')],
            stream: false,
            options: {
              temperature: 0,
              num_predict: this.caps.numPredictByTask?.[task] ?? this.caps.numPredict,
              ...(b.options ?? {}),
            },
          }),
        });
        if (!response.ok) {
          const errorText = await response.text();
          if (LOOP_ERROR_RE.test(errorText)) {
            logger.info('OCR loop backup looped too', { backup: b.name, durationMs: Date.now() - startTime });
            continue;
          }
          throw new Error(`Ollama returned ${response.status}: ${errorText}`);
        }
        result = await response.json();
      } catch (error) {
        if (!cutBy) throw error;
        logger.warn('OCR backup request failed — keeping the cut text', {
          backup: b.name, keptChars: kept.length, errorMessage: error instanceof Error ? error.message : String(error),
        });
        break;
      }
      const text = (result.response || '').trim();
      const cut = cutReason(result);
      if (cut) {
        if (cutBy !== 'stopped-early') cutBy = cut;
        longestCut = Math.max(longestCut, text.length);
        const usable = usableCutText(text, task);
        if (usable.length > kept.length) {
          kept = usable;
          keptWhole = usable === text;
        }
        logger.info('OCR backup was cut too', { backup: b.name, textLength: text.length, durationMs: Date.now() - startTime });
        continue;
      }
      const quality = assessOcrOutput(text, { task });
      if (losesText(quality.ok ? text : (quality.salvagedText ?? ''))) {
        logger.info('OCR backup gave less text than the cut answer', { backup: b.name, textLength: text.length, keptChars: kept.length });
        continue;
      }
      if (quality.ok) {
        logger.info('OCR backup succeeded', { backup: b.name, task, textLength: text.length, durationMs: Date.now() - startTime });
        return { text, confidence: text.length > 0 ? 1.0 : 0 };
      }
      if (quality.salvagedText) {
        logger.info('OCR loop backup kept a verified prefix', { backup: b.name, keptChars: quality.salvagedText.length });
        return { text: quality.salvagedText, confidence: 1.0, salvaged: true, salvagedFromLength: text.length };
      }
      logger.info('OCR loop backup output failed the quality gate', { backup: b.name, reasons: quality.reasons });
    }
    // Loops that ran to the length limit and left nothing usable are loops.
    if (cutBy && (kept || cutBy === 'stopped-early')) {
      logger.warn('OCR backups exhausted — the page text is cut', { model: this.model, task, tried, keptChars: kept.length });
      return cutResult(kept, cutBy, longestCut);
    }
    logger.warn('OCR loop backups exhausted — page has no OCR text', { model: this.model, task, tried });
    return { text: '', confidence: 0, rejected: true, rejectionReasons: ['repetition-loop'], rejectedTextLength: 0 };
  }

  async terminate(): Promise<void> {
    // No persistent resources to clean up
  }
}
