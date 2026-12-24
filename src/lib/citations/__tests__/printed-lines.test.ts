/** @jest-environment node */
/** Which numbers on a page are printed line numbers (docs/tasks/91, 98). SYNTHETIC text. */

import { printedLineNumbers } from '../line-number-detector';

const lines = (text: string) => printedLineNumbers(text).map((n) => n.line);
/** Transcript lines `from` to `to`, each with some words. */
const page = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${from + i}  words here`).join('\n');

describe('printedLineNumbers', () => {
  it('finds the numbers of a transcript page, and where they are', () => {
    const text = page(1, 25);
    const found = printedLineNumbers(text);
    expect(found.map((n) => n.line)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    for (const n of found) expect(text.slice(n.start, n.end)).toBe(String(n.line));
  });

  it.each([
    ['a short run', page(3, 6), []],
    ['no numbers', 'The lantern fell.', []],
    ['a number inside a sentence', 'He paid\n12 dollars\nand left.', []],
    ['numbers that do not follow each other', '3 a\n9 b\n4 c\n17 d\n2 e\n8 f', []],
    ['a numbered list with full stops', '1. a\n2. b\n3. c\n4. d\n5. e', []],
    ['numbers over 25', page(26, 40), []],
  ])('finds nothing in %s', (_name, text, expected) => {
    expect(lines(text)).toEqual(expected);
  });

  it('leaves out a page number above line 1', () => {
    expect(lines(`7\n${page(1, 6)}`)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('leaves out a number that is there twice, because one of them is text', () => {
    expect(lines(`${page(8, 11)}\n12 dollars\n${page(12, 16)}`)).toEqual([8, 9, 10, 11, 13, 14, 15, 16]);
  });
});
