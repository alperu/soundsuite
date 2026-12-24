/** @jest-environment node */
/** Every name and passage is SYNTHETIC (CLAUDE.md § Privacy). */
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

  it('keeps a repeated section heading in the page text', () => {
    const { page } = splitContextLine('[Case: Roe v. Doe]\n\nARGUMENT\nThe lease ended.');
    expect(page).toBe('ARGUMENT\nThe lease ended.');
  });
});
