/** @jest-environment node */
/** The phrase matching rules (docs/tasks/90). Every passage is SYNTHETIC. */

import { foldText, preparePattern } from '../text-match';

const find = (phrase: string, text: string, linePermissive = true): string | null => {
  const { regex } = preparePattern(phrase, { literal: true, linePermissive, fold: true });
  return regex!.exec(foldText(text))?.[0] ?? null;
};

describe('a plain phrase', () => {
  it.each([
    ['three dots match three dots only', 'one … two', 'one abc two', null],
    ['three dots match an ellipsis', 'one … two', 'one ... two', 'one ... two'],
    ['full-width brackets inside', 'amount （net） due', 'the amount （net） due', 'amount (net) due'],
    ['full-width brackets alone', '（net）', 'the （net） sum', '(net)'],
    ['a tab in the phrase', 'one\ttwo', 'one two', 'one two'],
    ['a line end in the phrase', 'one\r\n two', 'one two', 'one two'],
    ['a tab in the phrase, a line number in the text', 'one\ttwo', 'one\n14  two', 'one\n14  two'],
    ['words that the text joins', 'the court', 'thecourt', null],
    // These letters are not a plain letter and an accent, but the index stores them as plain letters.
    ['a letter with a stroke, or with no dot', 'Kirdal Sorvik Lodz Djuro', 'Kırdal Sørvik Łódź Đjuro', 'Kirdal Sorvik Lodz Djuro'],
    ['two letters in one', 'aeon strasse thorn oeuvre', 'æon straße þorn œuvre', 'aeon strasse thorn oeuvre'],
  ])('%s', (_name, phrase, text, expected) => {
    expect(find(phrase, text)).toBe(expected);
  });

  it('keeps the exact spacing with linePermissive false', () => {
    expect(find('one\ttwo', 'one two', false)).toBeNull();
    expect(find('one\ttwo', 'one\ttwo', false)).toBe('one\ttwo');
  });
});
