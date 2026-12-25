/** @jest-environment node */
/**
 * Cut OCR answers (bug 2026-12-24).
 *
 * Some Ollama versions stop in the middle of a page and still answer HTTP 200,
 * with `done: false` and no `done_reason`. The engine saved that part as the
 * whole page. The same image is cut at the same place every time, so the engine
 * must change the image, not ask again. All text here is invented.
 */

const mockResize = jest.fn();
jest.mock('sharp', () => {
  const sharp = jest.fn(() => ({
    metadata: async () => ({ width: 1000, height: 1400 }),
    resize: (o: { width: number }) => {
      mockResize(o.width);
      return { png: () => ({ toBuffer: async () => Buffer.from(`image-${o.width}`) }) };
    },
  }));
  return { __esModule: true, default: sharp };
});

import { OllamaOCREngine } from '../ollama-ocr-engine';
import { CachedOCREngine } from '../ocr-engine';
import { outcomeOf } from '../ocr-outcome';

const HOST = 'http://ocr-host:11434';
const MODEL = 'paddleocr-test';
const lines = (n: number) => Array.from({ length: n }, (_, i) => `${i + 1}. A distinct line of page text number ${i * 13}.`).join('\n');
const FULL = lines(30);
const PART = lines(10);
const LONGER_PART = lines(15);
const LOOP_TEXT = ('The quick brown fox jumps over the lazy dog.\n\n').repeat(200);
const LOOP_500 = { ok: false, status: 500, text: async () => '{"error":"prediction aborted, token repeat limit reached"}' };
const answer = (body: object) => ({ ok: true, json: async () => body });
const finished = (response: string) => answer({ response, done: true, done_reason: 'stop' });
const cut = (response: string) => answer({ response, done: false });

let bodies: { images: string[]; options: Record<string, number> }[];

function route(responses: unknown[]) {
  bodies = [];
  let i = 0;
  (global as unknown as { fetch: jest.Mock }).fetch = jest.fn((url: string, init?: { body?: string }) => {
    if (String(url).includes('/api/tags')) {
      return Promise.resolve({ ok: true, json: async () => ({ models: [{ name: `${MODEL}:latest` }] }) });
    }
    bodies.push(JSON.parse(init!.body!));
    return Promise.resolve(responses[Math.min(i++, responses.length - 1)]);
  });
}

const image = Buffer.from('full-image');
const engine = () => new OllamaOCREngine({ host: HOST, model: MODEL });

beforeEach(() => mockResize.mockClear());

describe('cut OCR answers', () => {
  it('asks again with a slightly smaller image and returns the full text', async () => {
    route([cut(PART), finished(FULL)]);
    const r = await engine().recognizeImage(image);
    expect(r.text).toBe(FULL);
    expect(r.truncated).toBeUndefined();
    expect(bodies).toHaveLength(2);
    expect(mockResize).toHaveBeenCalledWith(950);
    expect(bodies[1].images[0]).not.toBe(bodies[0].images[0]);
  });

  it('goes on to the next size when the first backup is cut too', async () => {
    route([cut(PART), cut(PART), finished(FULL)]);
    expect((await engine().recognizeImage(image)).text).toBe(FULL);
    expect(mockResize.mock.calls.map((c) => c[0])).toEqual([950, 800]);
  });

  it('keeps the longest part, marked as cut, when every backup is cut', async () => {
    route([cut(PART), cut(LONGER_PART), cut(PART)]);
    const r = await engine().recognizeImage(image);
    expect(r).toMatchObject({ text: LONGER_PART, truncated: true, salvaged: true });
    expect(outcomeOf(r)).toMatchObject({ outcome: 'salvaged', reasons: ['cut-off:stopped-early'] });
    expect(bodies).toHaveLength(5);
  });

  it('an empty cut answer is not reported as a page without text', async () => {
    route([cut('')]);
    expect(outcomeOf(await engine().recognizeImage(image)).outcome).toBe('rejected');
  });

  it('never keeps a cut table', async () => {
    route([cut('<table><tr><td>1</td></tr>')]);
    const r = await engine().recognizeTask(image, 'table');
    expect(r).toMatchObject({ text: '', rejected: true });
  });

  it('a loop backup that is cut is not accepted as the full page', async () => {
    route([LOOP_500, cut(PART), finished(FULL)]);
    expect((await engine().recognizeImage(image)).text).toBe(FULL);
  });

  it('a cut answer that is a loop is not kept', async () => {
    route([cut(LOOP_TEXT)]);
    const r = await engine().recognizeImage(image);
    expect(r.text.length).toBeLessThan(LOOP_TEXT.length / 10);
  });

  it('marks an answer that reached the length limit', async () => {
    route([answer({ response: PART, done: true, done_reason: 'length' })]);
    const r = await engine().recognizeImage(image);
    expect(r).toMatchObject({ text: PART, truncated: true, rejectionReasons: ['cut-off:length'] });
    expect(bodies).toHaveLength(1);
  });

  it('the OCR cache does not keep a cut page', async () => {
    route([cut(PART), cut(PART), cut(PART), cut(PART), cut(PART), finished(FULL)]);
    const cached = new CachedOCREngine(engine());
    expect((await cached.recognizeImage(image)).truncated).toBe(true);
    expect((await cached.recognizeImage(image)).text).toBe(FULL);
  });

  it.each([['empty', ''], ['very short', 'Page 3']])('a finished backup that is %s does not replace a longer cut text', async (_n, short) => {
    route([cut(PART), finished(short)]);
    const r = await engine().recognizeImage(image);
    expect(r).toMatchObject({ text: PART, truncated: true });
  });

  it('an empty finished backup does not turn a cut answer into a blank page', async () => {
    route([cut(LOOP_TEXT.slice(0, 300)), finished('')]);
    const r = await engine().recognizeImage(image);
    expect(r.text !== '' || r.rejected).toBe(true);
  });

  it('a loop backup that reached the length limit is kept over a very short finished one', async () => {
    const loopAtTheEnd = answer({ response: `${FULL}\n${LOOP_TEXT}`, done: true, done_reason: 'length' });
    route([LOOP_500, loopAtTheEnd, finished('Page 3')]);
    const r = await engine().recognizeImage(image);
    expect(r.text.length).toBeGreaterThan(400);
    expect(r.truncated).toBe(true);
  });

  it('keeps the cut text when a backup request fails, without starting again', async () => {
    route([cut(PART), { ok: false, status: 503, text: async () => 'server busy' }]);
    const r = await engine().recognizeImage(image);
    expect(r).toMatchObject({ text: PART, truncated: true });
    expect(bodies).toHaveLength(2);
  });

  it('an empty cut answer and a failed backup do not fail the document', async () => {
    route([cut(''), { ok: false, status: 503, text: async () => 'server busy' }]);
    expect((await engine().recognizeImage(image)).rejected).toBe(true);
    expect(bodies).toHaveLength(2);
  });

  it('a full reading wins over a longer prefix that still holds repeats', async () => {
    // One long line, so the salvage step finds the loop late.
    const prefix = `${FULL} ${'the key is on the table near the old garage door '.repeat(200)}`;
    route([cut(prefix), finished(FULL)]);
    expect((await engine().recognizeImage(image)).text).toBe(FULL);
  });

  it('loops that ran to the length limit are reported as loops', async () => {
    route([LOOP_500, answer({ response: LOOP_TEXT.slice(0, 200).repeat(20), done: true, done_reason: 'length' }), LOOP_500]);
    const r = await engine().recognizeImage(image);
    if (r.rejected) expect(r.rejectionReasons).toEqual(['repetition-loop']);
    else expect(r.rejectionReasons).toEqual(['cut-off:length']);
  });

  it('a finished answer needs one request', async () => {
    route([finished(FULL)]);
    expect((await engine().recognizeImage(image)).text).toBe(FULL);
    expect(bodies).toHaveLength(1);
  });
});
