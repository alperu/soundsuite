/**
 * @jest-environment node
 *
 * Which reading of a page to keep (docs/tasks/52-partial-index-repair.md).
 * All text is invented.
 */

import { betterReading, readDrawnPage } from '../page-reading';
import type { OCRResult } from '../ocr-engine';

/** Real words have no digits: aa, ba, ca ... */
const nth = (i: number) => String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26));
const lines = (n: number) => Array.from({ length: n }, (_, i) => `Item${nth(i)} garage key${nth(i)} returned`).join('\n');
const read = (text: string, more: Partial<OCRResult> = {}): OCRResult => ({ text, confidence: 90, ...more });

describe('betterReading', () => {
  it.each([
    ['more different words', read(lines(5)), read(lines(20)), 'other'],
    ['fewer different words', read(lines(20)), read(lines(5)), 'current'],
    ['the same words', read(lines(20)), read(lines(20)), 'current'],
    ['longer text that only repeats', read(lines(20)), read('the key is here '.repeat(500)), 'current'],
    ['no text', read(lines(2)), read(''), 'current'],
    ['text, where there was none', read(''), read('Exhibit 7'), 'other'],
    ['a misread copy that also skips lines', read(lines(30)), read(lines(27).replace(/garage/g, () => `gar${Math.random().toString(36).slice(2, 7)}`)), 'current'],
    ['the same words, where the first was cut', read(lines(20), { truncated: true }), read(lines(20)), 'other'],
    ['fewer words, where the first was cut', read(lines(20), { truncated: true }), read(lines(5)), 'current'],
    ['more words, but cut', read(lines(5)), read(lines(20), { truncated: true }), 'other'],
    ['accented words', read('año niñez'), read('año niñez señal término día mañana'), 'other'],
  ])('with %s', (_n, current, other, expected) => {
    expect(betterReading(current, other)).toBe(expected === 'other' ? other : current);
  });
});

describe('betterReading on a scanned transcript', () => {
  const spoken = Array.from({ length: 25 }, (_, i) => `The witness${nth(i)} saw door${nth(i)} and window${nth(i)} near garage${nth(i)} that evening${nth(i)}`);
  const numbered = (n: number) => spoken.slice(0, n).map((l, i) => `${i + 1}  ${l}`).join('\n');

  it.each([
    ['a whole reading without them, when it was cut', read(numbered(24), { truncated: true }), read(spoken.join('\n')), 'current'],
    ['a few more words without them', read(numbered(21)), read(spoken.join('\n')), 'current'],
    ['more numbers, but the last lines missing', read(numbered(25).replace('\n5  ', '\n').replace('\n21  ', '\n')), read(numbered(22)), 'current'],
    ['numbers, but the last lines missing', read(spoken.join('\n')), read(numbered(20), { truncated: true }), 'current'],
    ['the same words without them', read(spoken.join('\n')), read(numbered(25)), 'other'],
    ['a column of numbers that no words follow', read(numbered(25)), read(`${spoken.join('\n')}\n${spoken.map((_, i) => i + 1).join('\n')}`), 'current'],
    ['a longer reading with one number less', read(numbered(12)), read(numbered(25).replace('\n25  ', '\n')), 'other'],
  ])('keeps the printed line numbers against %s', (_n, current, other, expected) => {
    expect(betterReading(current, other)).toBe(expected === 'other' ? other : current);
  });

  // Lost testimony breaks a citation too.
  it.each([
    ['without two of the numbers', read(numbered(20), { truncated: true }), read(numbered(25).replace('\n4  ', '\n').replace('\n22  ', '\n'))],
    ['without any numbers, when half of the page was cut', read(numbered(13), { truncated: true }), read(spoken.join('\n'))],
  ])('takes the whole page %s', (_n, current, other) => {
    expect(betterReading(current, other)).toBe(other);
  });

  it.each([['3', 'EXHIBIT A\n3'], ['Page 3', 'Exhibit 3']])('takes a longer cover page over "%s"', (a, b) => {
    const other = read(b);
    expect(betterReading(read(a), other)).toBe(other);
  });

  it('takes the same words with line numbers when the first text is too short to index', () => {
    const text = ['Q. Did it?', 'A. It did.', 'Q. All day?', 'A. Yes, sir.', 'Q. And then?', 'A. I left.', 'Q. Alone?', 'A. Alone.'];
    const current = read(text.join('\n'));
    const other = read(text.map((l, i) => `${i + 1}  ${l}`).join('\n'));
    expect(current.text.length).toBeLessThan(100);
    expect(other.text.length).toBeGreaterThanOrEqual(100);
    expect(betterReading(current, other)).toBe(other);
  });

  it('keeps a clean reading against a misread copy', () => {
    // Every eighth word has a wrong letter, so the copy has more different words.
    const clean = 'the tenant returned the garage key and the landlord closed the front door of the house '.repeat(12);
    let n = 0;
    const misread = clean.replace(/\w+/g, (w) => (++n % 8 === 0 ? `${w.slice(0, -1)}${nth(n)}` : w));
    expect(betterReading(read(clean), read(misread)).text).toBe(clean);
  });

  describe('against a drawing that OCR cut', () => {
    const counting = Array.from({ length: 400 }, (_, i) => `Page ${i + 1} of 400`).join('\n');
    const loop = read(`${numbered(8)}\n${counting}`, { truncated: true });

    it.each<[string, OCRResult, OCRResult]>([
      ['a loop that counts', read(numbered(25)), loop],
      ['a loop that counts, on one line', read(spoken.join('\n')), read(`${spoken.slice(0, 8).join('\n')}\n${counting.replace(/\n/g, ' ')}`, { truncated: true })],
      ...Object.entries({
        'bare numbers': (n: number) => `${n}`, 'page stamps': (n: number) => `ABC${String(n).padStart(6, '0')}`,
        'numbered empty answers': (n: number) => `${n}  ${n % 2 ? 'Q.' : 'A.'}`, amounts: (n: number) => `$${n}.00`,
        'numbered exhibits': (n: number) => `Exhibit A-${n}`,
      }).map(([name, item]) => [`a loop of ${name}`, read(numbered(24)),
        read(`${numbered(8)}\n${Array.from({ length: 400 }, (_, i) => item(i + 9)).join('\n')}`, { truncated: true })] as [string, OCRResult, OCRResult]),
      ['a numbered text without the last answer', read(`${spoken.slice(0, 24).join('\n')}\nA. No.`), read(numbered(24), { truncated: true })],
    ])('keeps the whole page, not %s', (_n, whole, cut) => {
      expect(betterReading(whole, cut)).toBe(whole);
    });

    it('takes a whole page over the loop, and a cut page over a logo', () => {
      const whole = read(numbered(25));
      expect(betterReading(loop, whole)).toBe(whole);
      const bare = read(`${lines(8)}\n${Array.from({ length: 100 }, (_, i) => i + 9).join('\n')}`, { truncated: true });
      expect(betterReading(bare, read(lines(24)))).toMatchObject({ text: lines(24) });
      const logo = read('Invented Roofing and Painting Company, 12 Sample Street, Exampletown, telephone 555 0100, open every day of the week');
      const page = read(lines(30), { truncated: true });
      expect(betterReading(logo, page)).toBe(page);
    });

    it('keeps a salvaged text that has more lines', () => {
      const salvaged = read(numbered(25), { salvaged: true });
      const other = read(`${numbered(23)}\n${`${spoken[22]}\n`.repeat(10)}`, { truncated: true });
      expect(betterReading(salvaged, other)).toBe(salvaged);
    });
  });

  describe('on a table of amounts', () => {
    const rows = (n: number, name = '') => Array.from({ length: n }, (_, i) =>
      `${name}${1000 + i} ${(i % 12) + 1}/${(i * 7) % 28 + 1}/2030 ${200 + i * 37}.${10 + (i * 13) % 89}`).join('\n');
    const cut = { truncated: true };

    it.each<[string, OCRResult, OCRResult]>([
      ['a cut one', read(rows(35)), read(rows(10), cut)],
      ['one without the last rows', read(rows(35)), read(rows(30))],
      ['a letterhead', read(rows(35)), read(`Invented Savings Bank, Sample Street, Exampletown\nStatement of account for the tenant of the garage\nCall our friendly staff any day`)],
      ['a letterhead and fewer rows', read(`Date Check Amount\n${rows(35)}`), read(`Invented Savings Bank, Sample Street, Exampletown\nStatement of account\nDate Check Amount\n${rows(20)}`)],
      ['a loop that counts', read(rows(35)), read(`${rows(8)}\n${Array.from({ length: 300 }, (_, i) => i + 9).join('\n')}`, cut)],
      ['a shorter part', read(rows(30), cut), read(rows(10), cut)],
    ])('keeps the fuller table, not %s', (_n, table, other) => {
      expect(betterReading(table, other)).toBe(table);
    });

    it.each([['', 'numbers only'], ['Check ', 'the same word in each row']])('takes the longer of two parts (%s%s)', (name) => {
      const more = read(rows(30, name), cut);
      expect(betterReading(read(rows(5, name), cut), more)).toBe(more);
    });
  });

  it('keeps a cut table of numbers against a text without most of them', () => {
    const table = Array.from({ length: 60 }, (_, i) => `Rent ${1000 + i * 37} ${i * 53}.10`).join('\n');
    const cut = read(table, { truncated: true });
    expect(betterReading(cut, read(`Rent\n${'Rent 1000 0.10\n'.repeat(60)}`))).toBe(cut);
  });

  it('keeps a cut text against a longer loop', () => {
    const cut = read(lines(20), { truncated: true });
    expect(betterReading(cut, read('the same line again and again\n'.repeat(400), { truncated: true }))).toBe(cut);
  });

  it('takes the full page when the first text mostly repeats', () => {
    const loop = read('the same line again and again\n'.repeat(60), { salvaged: true });
    const page = read(lines(30));
    expect(betterReading(loop, page)).toBe(page);
  });
});

describe('readDrawnPage', () => {
  const PLAIN = Buffer.from('plain');
  const prepare = async () => Buffer.from('prepared');
  const run = async (answers: Record<string, OCRResult | Error>, prep = prepare) => {
    const calls: string[] = [];
    const result = readDrawnPage(PLAIN, prep, async (b) => {
      calls.push(b.toString());
      const a = answers[b.toString()];
      if (a instanceof Error) throw a;
      return a;
    });
    return { result: await result, calls };
  };

  it('uses the plain drawing when it reads well', async () => {
    const plain = read(lines(20));
    expect(await run({ plain })).toEqual({ result: plain, calls: ['plain'] });
  });

  it.each([
    ['rejected', read('', { rejected: true })],
    ['cut', read(lines(8), { truncated: true })],
    ['a loop with a good start', read(lines(8), { salvaged: true })],
    ['a few words', read('Stamp 4')],
  ])('tries the prepared drawing when the plain one gives %s', async (_n, plain) => {
    const prepared = read(lines(20));
    expect(await run({ plain, prepared })).toEqual({ result: prepared, calls: ['plain', 'prepared'] });
  });

  it('keeps the first part of the page when the second try fails', async () => {
    const plain = read(lines(8), { truncated: true });
    expect((await run({ plain, prepared: new Error('server down') })).result).toBe(plain);
    expect((await run({ plain }, async () => { throw new Error('bad image'); })).result).toBe(plain);
    const label = read('EXHIBIT 7');
    expect((await run({ plain: label }, async () => { throw new Error('bad image'); })).result).toBe(label);
  });

  // Else the page counts as a photo with no text, and nobody reads it again.
  it.each([['no text', ''], ['a few words', 'Stamp 4']])('says the page is not read when the first try gives %s and the second fails', async (_n, text) => {
    const refused = read('', { rejected: true, rejectionReasons: ['repetition-loop'] });
    expect((await run({ plain: read(text), prepared: refused })).result).toBe(refused);
    await expect(run({ plain: read(text), prepared: new Error('server down') })).rejects.toThrow('server down');
  });

  it('does not send the same image twice', async () => {
    expect((await run({ plain: read('Stamp 4') }, async () => PLAIN)).calls).toEqual(['plain']);
  });
});
