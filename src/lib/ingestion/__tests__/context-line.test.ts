/** @jest-environment node */
/** Every name and passage is SYNTHETIC (CLAUDE.md § Privacy). */
import { buildAnnotationMarkers } from '../annotation-extractor';
import { splitContextLine } from '../context-line';

const PAGE = 'The violet harbor lease ended.\n\nNothing else was said.';

describe('splitContextLine', () => {
  it.each([
    ['case, filing and summary', '[Case: Roe v. Doe | Filing: Motion | Summary: The movant asks for more time]\n\n'],
    ['a filing with no case', '[Filing: Motion]\n\n'],
    ['a summary only', '[Summary: The movant asks for more time]\n\n'],
    ['a summary that holds a ]', '[Case: Roe v. Doe | Summary: The order [sealed] gives more time [2 days]]\n\n'],
    ['a summary with a line break', '[Case: Roe v. Doe | Summary: First point.\nSecond point.]\n\n'],
  ])('splits off %s', (_name, context) => {
    expect(splitContextLine(context + PAGE)).toEqual({ context, page: PAGE });
  });

  it.each([
    ['no added line', PAGE],
    ['page text that starts with a bracket', '[Sealed exhibit]\n\nThe violet harbor lease ended.'],
    ['an added line with no end', '[Case: Roe v. Doe | Filing: Motion] The lease ended.'],
    ['an empty text', ''],
  ])('leaves the text whole: %s', (_name, text) => {
    expect(splitContextLine(text)).toEqual({ context: '', page: text });
  });

  it.each([
    ['a comment by a reader', { type: 'highlight', author: 'A. Reader', comment: 'Is this true?\nAsk.', coveredText: 'The violet harbor' }],
    ['a long marked passage', { type: 'strikeout', coveredText: 'violet '.repeat(30) }],
    ['a passage cut inside a character', { type: 'underline', coveredText: `${'v'.repeat(99)}\u{1F600} harbor` }],
  ])('splits off the annotation markers too: %s', (_name, annotation) => {
    const stored = JSON.stringify([{ charStartOffset: 0, charEndOffset: 1, ...annotation }]);
    // The index stores half a character as U+FFFD.
    const markers = buildAnnotationMarkers(JSON.parse(stored)).replace(/\p{Cs}/gu, '\uFFFD');
    for (const line of ['[Case: Roe v. Doe | Summary: The movant asks for more time]\n\n', '']) {
      expect(splitContextLine(markers + line + PAGE, stored)).toEqual({ context: markers + line, page: PAGE });
    }
  });

  it.each([['no markers in the text', '[{"type":"highlight","coveredText":"x"}]'], ['a value that is not JSON', '{']])(
    'leaves the text whole, and says that it is not sure: %s', (_name, stored) => {
      expect(splitContextLine(PAGE, stored)).toEqual({ context: '', page: PAGE, unsure: true });
    });

  it('keeps a repeated section heading in the page text', () => {
    const { page } = splitContextLine('[Case: Roe v. Doe]\n\nARGUMENT\nThe lease ended.');
    expect(page).toBe('ARGUMENT\nThe lease ended.');
  });
});
