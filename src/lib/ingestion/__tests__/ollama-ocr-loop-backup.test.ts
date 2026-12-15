/** @jest-environment node */
/**
 * OCR loop backup (bug 2026-12-14).
 *
 * PaddleOCR-VL loops on some pages: Ollama aborts with 500 "token repeat
 * limit reached", or the output fails the quality gate as a repetition loop.
 * At temperature 0 the same request loops the same way, so the 3 identical
 * retries were wasted, and one such page failed its whole document (5 of 6
 * ERROR documents on the server, after 4–60 min of OCR each).
 *
 * Measured on real loop pages: the same image at 60 % width read cleanly on
 * every page that looped; repeat_penalty 1.3 also broke the loop but cut one
 * normal page to 9 characters, so it is the second backup. A page that still
 * loops after both comes back REJECTED (no text), like any other quality-gate
 * rejection, instead of throwing and failing the document.
 */

const mockResize = jest.fn();
jest.mock('sharp', () => {
  const sharp = jest.fn(() => ({
    metadata: async () => ({ width: 1000, height: 1400 }),
    resize: (o: { width: number }) => {
      mockResize(o.width);
      return { png: () => ({ toBuffer: async () => Buffer.from('small-image') }) };
    },
  }));
  return { __esModule: true, default: sharp };
});

import { OllamaOCREngine } from '../ollama-ocr-engine';
import { CachedOCREngine } from '../ocr-engine';

const HOST = 'http://ocr-host:11434';
const MODEL = 'test-vision-model';
const LOOP_500 = { ok: false, status: 500, text: async () => '{"error":"prediction aborted, token repeat limit reached"}' };
const GOOD = Array.from({ length: 30 }, (_, i) => `${i + 1}. A distinct line of page text number ${i * 13}.`).join('\n');
const LOOP_TEXT = ('The quick brown fox jumps over the lazy dog.\n\n').repeat(200);
const ok = (text: string) => ({ ok: true, json: async () => ({ response: text }) });

let mockFetch: jest.Mock;
let generateBodies: any[];

function route(responses: any[]) {
  generateBodies = [];
  let i = 0;
  mockFetch.mockImplementation((url: string, init?: { body?: string }) => {
    if (String(url).includes('/api/tags')) {
      return Promise.resolve({ ok: true, json: async () => ({ models: [{ name: `${MODEL}:latest` }] }) });
    }
    generateBodies.push(JSON.parse(init!.body!));
    const r = responses[Math.min(i++, responses.length - 1)];
    return Promise.resolve(r);
  });
}

beforeEach(() => {
  mockFetch = jest.fn();
  (global as any).fetch = mockFetch;
  mockResize.mockClear();
});

describe('OCR loop backup', () => {
  const image = Buffer.from('full-image');

  it('a repeat-limit 500 goes straight to the downscaled image, no identical retries', async () => {
    route([LOOP_500, ok(GOOD)]);
    const engine = new OllamaOCREngine({ host: HOST, model: MODEL });
    const t0 = Date.now();
    const r = await engine.recognizeImage(image);
    expect(r.text).toBe(GOOD);
    expect(generateBodies).toHaveLength(2);
    expect(generateBodies[1].images[0]).toBe(Buffer.from('small-image').toString('base64'));
    expect(mockResize).toHaveBeenCalledWith(600);
    expect(Date.now() - t0).toBeLessThan(2000); // no 3–7 s retry backoff
  });

  it('falls through to repeat_penalty when the downscaled image loops too', async () => {
    route([LOOP_500, LOOP_500, ok(GOOD)]);
    const engine = new OllamaOCREngine({ host: HOST, model: MODEL });
    const r = await engine.recognizeImage(image);
    expect(r.text).toBe(GOOD);
    expect(generateBodies).toHaveLength(3);
    expect(generateBodies[2].options.repeat_penalty).toBe(1.3);
    expect(generateBodies[2].images[0]).toBe(image.toString('base64'));
  });

  it('a page that loops on every backup comes back rejected, not thrown', async () => {
    route([LOOP_500]);
    const engine = new OllamaOCREngine({ host: HOST, model: MODEL });
    const r = await engine.recognizeImage(image);
    expect(r.text).toBe('');
    expect(r.rejected).toBe(true);
    expect(r.rejectionReasons).toContain('repetition-loop');
    expect(generateBodies).toHaveLength(3);
  });

  it('a quality-gate repetition loop also gets the backup', async () => {
    route([ok(LOOP_TEXT), ok(GOOD)]);
    const engine = new OllamaOCREngine({ host: HOST, model: MODEL });
    const r = await engine.recognizeImage(image);
    expect(r.text).toBe(GOOD);
    expect(generateBodies).toHaveLength(2);
  });

  it('a backup output that fails the gate is not accepted', async () => {
    route([LOOP_500, ok(LOOP_TEXT), ok(GOOD)]);
    const engine = new OllamaOCREngine({ host: HOST, model: MODEL });
    const r = await engine.recognizeImage(image);
    expect(r.text).toBe(GOOD);
    expect(generateBodies).toHaveLength(3);
  });

  it('a host error that is not a loop still throws after its retries', async () => {
    jest.useFakeTimers({ doNotFake: ['Date'] });
    route([{ ok: false, status: 500, text: async () => '{"error":"model runner crashed"}' }]);
    const engine = new OllamaOCREngine({ host: HOST, model: MODEL });
    const p = engine.recognizeImage(image);
    const assertion = expect(p).rejects.toThrow(/model runner crashed/);
    await jest.advanceTimersByTimeAsync(20_000);
    await assertion;
    expect(generateBodies).toHaveLength(3);
    jest.useRealTimers();
  });

  it('the OCR cache does not keep a rejected page, so a re-run asks again', async () => {
    route([LOOP_500, LOOP_500, LOOP_500, ok(GOOD)]);
    const cached = new CachedOCREngine(new OllamaOCREngine({ host: HOST, model: MODEL }));
    expect((await cached.recognizeImage(image)).rejected).toBe(true);
    expect((await cached.recognizeImage(image)).text).toBe(GOOD);
  });
});
