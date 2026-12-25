/** @jest-environment node */
/**
 * The joined text of a document, and quotations in it (docs/tasks/90). Each test
 * tries to make the code claim words that no page holds. Every passage is SYNTHETIC.
 */

import { buildDocumentText, compileQuote, findQuote } from '../page-text';
import type { SearchResult } from '../../vector/vector-store';

let index = 0;
beforeEach(() => { index = 0; });
const chunk = (page: number, text: string, metadata: Partial<SearchResult['metadata']> = {}): SearchResult => ({
  chunkId: `c${index}`,
  text,
  score: 0,
  metadata: { documentId: 'd', caseId: 'c', pageNumber: page, chunkIndex: index++, isExhibit: false, ...metadata },
});
/** A chunk from the structured chunker: the heading is the first line of its text. */
const block = (page: number, body: string, orders: number[], heading = '', blockType = 'paragraph') =>
  chunk(page, (heading ? `${heading}\n` : '') + body, { blockType, blockOrders: orders, ...(heading ? { headingPath: heading } : {}) });

/** Each hit as `kind@pages`, sorted. */
const hits = (rows: SearchResult[], quote: string) =>
  findQuote(buildDocumentText(rows), compileQuote(quote)!)
    .map((h) => `${h.kind}@${h.from === h.to ? h.from : `${h.from}-${h.to}`}`).sort();
const transcript = (from: number, words: string[]) => words.map((w, i) => `${from + i}  ${w}`).join('\n');

describe('a quotation over a seam', () => {
  it('runs over two chunks of one page', () => {
    const rows = [chunk(4, 'He said that the court will'), chunk(4, 'take a recess now.')];
    expect(hits(rows, 'the court will take a recess')).toEqual(['exact@4']);
  });

  it('runs over two pages, and names both', () => {
    const rows = [chunk(4, 'He said that the court will'), chunk(5, 'take a recess now.')];
    expect(hits(rows, 'the court will take a recess')).toEqual(['exact@4-5']);
  });

  it('runs over two pages when the first one also has a second reading by OCR', () => {
    const ocr = (page: number, text: string) => block(page, text, [2], '', 'page_ocr');
    // The indexer numbers the OCR copies after all the other chunks.
    const rows = [
      block(4, 'Qzvk xrwp.\nThe clerk noted that the landlord', [0, 1]), block(5, 'would pay for the roof.', [0]), block(6, 'Signed.', [0]),
      ocr(4, 'The key came back. The clerk noted that the lamdlord'), ocr(4, 'Page 4 of 9'), ocr(5, 'would pay for the roof. Page 5 of 9'),
    ];
    expect(hits(rows, 'noted that the landlord would pay for')).toEqual(['exact@4-5']);
    expect(hits(rows, 'The key came back')).toEqual(['exact@4']);
    expect(hits(rows, 'the roof. Signed')).toEqual(['exact@5-6']);
    expect(hits(rows, 'would pay for the roof. The key')).toEqual([]);
  });

  it('does not jump over a page with no text', () => {
    const rows = [chunk(4, 'the court will'), chunk(6, 'take a recess')];
    expect(hits(rows, 'the court will take a recess')).toEqual([]);
  });

  it('sorts the chunks by number, not by the order of the rows', () => {
    const rows = [chunk(4, 'the court will'), chunk(4, 'take a recess')].reverse();
    expect(hits(rows, 'will take')).toEqual(['exact@4']);
  });

  it('is never sure of a join when a chunk number is there twice', () => {
    const rows = [chunk(4, 'the court will'), chunk(4, 'take a recess'), chunk(9, 'other', { chunkIndex: 0 })];
    expect(hits(rows, 'the court will take')).toEqual(['missing-text@4']);
    expect(hits(rows, 'take a recess')).toEqual(['exact@4']);
    expect(hits(rows, 'recess other')).toEqual([]);
  });

  it.each([[4, 'missing-text@4'], [5, 'missing-text@4-5']])(
    'does not join two chunks when the number between them is gone (page %i)', (page, expected) => {
      const rows = [chunk(4, 'the court will'), chunk(4, 'not today'), chunk(page, 'take a recess')];
      rows.splice(1, 1);
      expect(hits(rows, 'the court will take a recess')).toEqual([expected]);
    });

  it('removes a long overlap', () => {
    const same = 'and the clerk shall file the order';
    const rows = [chunk(4, `The court signed it, ${same}`), chunk(4, `${same} on Monday.`)];
    expect(hits(rows, `signed it, ${same} on Monday`)).toEqual(['exact@4']);
    expect(hits(rows, 'file the order and the clerk')).toEqual([]);
  });

  it('does not trust a short overlap: it can be the same words twice', () => {
    const rows = [chunk(4, 'the lantern fell. Yes, sir.'), chunk(4, 'Yes, sir. Then we left.')];
    expect(hits(rows, 'fell. Yes, sir. Then we')).toEqual([]);
    expect(hits(rows, 'Yes, sir. Yes, sir.')).toEqual(['missing-text@4']);
  });

  it('keeps each exhibit image apart, and still searches it', () => {
    const image = (path: string, text: string) => chunk(4, text, { isExhibit: true, exhibitPath: path, chunkIndex: 0 });
    const rows = [chunk(4, 'the court will'), image('a.png', 'take a recess'), image('b.png', 'until noon')];
    expect(hits(rows, 'the court will take')).toEqual([]);
    expect(hits(rows, 'a recess until noon')).toEqual([]);
    expect(hits(rows, 'take a recess')).toEqual(['exact@4']);
    expect(hits(rows, 'until noon')).toEqual(['exact@4']);
  });
});

describe('text that the indexer put in', () => {
  it('leaves out the added line', () => {
    const rows = [chunk(1, '[Case: Roe | Summary: a silver spoon]\n\nThe lantern fell.')];
    expect(hits(rows, 'a silver spoon')).toEqual([]);
    expect(hits(rows, 'lantern fell')).toEqual(['exact@1']);
  });

  it('leaves out the comment of a reader, and the added line after it', () => {
    const annotations = JSON.stringify([{ type: 'highlight', comment: 'the witness lied', coveredText: 'The lantern' }]);
    const rows = [chunk(1, '[HIGHLIGHTED: "the witness lied"] "The lantern"\n[Case: Roe | Summary: a silver spoon]\n\nThe lantern fell.', { annotations })];
    expect(hits(rows, 'the witness lied')).toEqual([]);
    expect(hits(rows, 'a silver spoon')).toEqual([]);
    expect(hits(rows, 'the lantern fell')).toEqual(['exact@1']);
  });

  it('leaves out a heading that is repeated at the top of a chunk', () => {
    const rows = [block(1, 'The lantern fell', [1], 'BACKGROUND'), block(1, 'by the tin roof.', [2], 'BACKGROUND')];
    expect(hits(rows, 'fell by the tin roof')).toEqual(['exact@1']);
    expect(hits(rows, 'background by the tin roof')).toEqual([]);
    expect(hits(rows, 'background the lantern fell')).toEqual(['exact@1']);
  });

  it('leaves out a repeated heading of the older chunker', () => {
    const same = 'and it lay by the tin roof all day';
    const rows = [chunk(1, `BACKGROUND\nThe lantern fell, ${same}`), chunk(1, `BACKGROUND\n${same} long.`)];
    expect(hits(rows, `lantern fell, ${same} long`)).toEqual(['exact@1']);
    expect(hits(rows, 'background and it lay')).toEqual([]);
  });

  it('does not call a heading and a text exact when they may stand apart', () => {
    const rows = [chunk(1, 'BACKGROUND\nThe lantern fell.'), chunk(1, 'BACKGROUND\nA tin roof.')];
    expect(hits(rows, 'background a tin roof')).toEqual(['missing-text@1']);
    expect(hits(rows, 'fell. a tin roof')).toEqual([]);
  });

  it('leaves out the header row that each part of a table repeats', () => {
    const rows = [
      block(1, 'Item Amount\nRent 500', [3], '', 'table'), block(1, 'Item Amount\nFood 300', [3], '', 'table'),
    ];
    expect(hits(rows, 'Rent 500 Food 300')).toEqual(['exact@1']);
    expect(hits(rows, 'Amount Food 300')).toEqual([]);
  });

  it('does not read the heading of a fallback page twice', () => {
    const rows = [block(1, 'TAB C\nThe lantern', [0, 1], 'TAB C', 'page_fallback')];
    expect(hits(rows, 'tab c the lantern')).toEqual(['exact@1']);
    expect(hits(rows, 'tab c tab c')).toEqual([]);
  });

  it('reads the cut in a long figure as missing text', () => {
    const rows = [block(1, 'Figure: the lantern … the tin roof', [2], '', 'figure')];
    expect(hits(rows, 'the lantern … the tin roof')).toEqual(['missing-text@1']);
    expect(hits(rows, 'figure: the lantern')).toEqual([]);
    expect(hits(rows, 'the tin roof')).toEqual(['exact@1']);
  });

  it('reads a block that the index left out as missing text', () => {
    const rows = [block(1, 'The court denies', [1]), block(1, 'the motion.', [3])];
    expect(hits(rows, 'the court denies the motion')).toEqual(['missing-text@1']);
  });

  it('goes from page to page around a footnote, and says so', () => {
    const rows = [
      block(1, 'The court denies', [4]), block(1, 'See the order', [5], '', 'footnote'), block(2, 'the motion.', [0]),
    ];
    expect(hits(rows, 'the court denies the motion')).toEqual(['missing-text@1-2']);
    expect(hits(rows, 'the order the motion')).toEqual([]);
    expect(hits(rows, 'see the order')).toEqual(['exact@1']);
  });

  it('is not sure of the order of a table and the text beside it', () => {
    const rows = [block(1, 'The rent is', [4]), block(1, '500 dollars', [5], '', 'table')];
    expect(hits(rows, 'the rent is 500 dollars')).toEqual(['missing-text@1']);
  });

  it.each([[2, 'exact@1-2'], [3, 'missing-text@1-2']])(
    'joins two pages when only the header and the page number are missing (first block %i)', (first, expected) => {
      expect(hits([block(1, 'The court denies', [4]), block(2, 'the motion.', [first])], 'court denies the motion'))
        .toEqual([expected]);
    });
});

describe('transcript line numbers', () => {
  const rows = [chunk(3, transcript(8, ['He said', 'that he had', 'paid', 'it all in', 'dollars and', 'left.']))];

  it('crosses a printed line number', () => {
    expect(hits(rows, 'that he had paid it all')).toEqual(['across-line-number@3']);
  });

  it('does not read a printed line number as a word', () => {
    expect(hits(rows, 'it all in 12 dollars')).toEqual(['different-number@3']);
  });

  it('does not leave out a real number', () => {
    expect(hits([chunk(3, 'He paid 500 dollars.')], 'paid dollars')).toEqual(['skipped-number@3']);
    expect(hits([chunk(3, 'He paid\n12 dollars.')], 'paid dollars')).toEqual(['skipped-number@3']);
    expect(hits([chunk(3, 'He paid\n12 dollars.')], 'paid 12 dollars')).toEqual(['exact@3']);
  });

  it('says when the words of two speakers are joined', () => {
    const two = [chunk(3, transcript(8, ['Q.  Did he see', 'A.  the lantern.', 'Q.  When?', 'A.  Noon.', 'Q.  Why?']))];
    expect(hits(two, 'did he see the lantern')).toEqual(['speaker-label@3']);
    const bare = [chunk(3, transcript(8, ['Q Did he see', 'A the lantern.', 'Q When?', 'A Noon.', 'Q Why?']))];
    expect(hits(bare, 'did he see the lantern')).toEqual(['speaker-label@3']);
  });

  it('crosses the first line number of the next page', () => {
    const two = [chunk(3, transcript(21, ['a', 'b', 'c', 'd', 'the court will'])),
      chunk(4, transcript(1, ['take a recess', 'b', 'c', 'd', 'e']))];
    expect(hits(two, 'the court will take a recess')).toEqual(['across-line-number@3-4']);
  });
});

describe('nearly the same words', () => {
  it.each([
    ['a word inside a word', 'she ran home', 'he ran home', []],
    ['joined words, too short to be sure', 'in thecourt now', 'the court', []],
    ['joined words', 'in thecourt of appeals now', 'the court of appeals', ['spacing@1']],
    ['split words', 'in the c ourt of app eals now', 'the court of appeals', ['spacing@1']],
    ['joined words that start inside a word', 'she ranhome to the farm', 'he ran home to the farm', []],
    ['a part of a hyphened word', 'a non-compliant tenant', 'compliant tenant', ['punctuation@1']],
    ['a part of an amount', 'paid 1,500 dollars', '500 dollars', ['punctuation@1']],
    ['an amount that goes on', 'he paid $5.50 then', 'he paid $5', ['punctuation@1']],
    ['an amount that goes on, with the full stop', 'he paid $5.50 then', 'he paid $5.', ['punctuation@1']],
    ['a part of a number with no zero in front', 'he paid .5 percent then', '5 percent', ['punctuation@1']],
    ['a number below zero', 'a change of -5 percent', '5 percent', ['punctuation@1']],
    ['a part of a fraction', 'he sold 5\u00BD acres', '2 acres', ['punctuation@1']],
    ['the whole fraction', 'he sold 5\u00BD acres', 'sold 5\u00BD acres', ['exact@1']],
    ['a number after a long dash', 'he paid—5 percent', '5 percent', ['exact@1']],
    ['a number after a full stop', 'see No.5 there', '5 there', ['exact@1']],
    ['a name that goes on', "the party's motion", 'the party', ['punctuation@1']],
    ['another full stop', 'the rent and the tax', 'the rent.', ['punctuation@1']],
    ['a space before a comma', 'the order , dated', 'the order, dated', ['punctuation@1']],
    ['a word split at a line end', 'the fore-\nclosed home', 'the foreclosed home', ['punctuation@1']],
    ['a hyphen and a space', 'a well- known man', 'a well-known man', ['punctuation@1']],
    ['a long dash beside a word', 'the order—the final one', 'the final one', ['exact@1']],
    ['a long dash in both', 'the order—the final one', 'order—the final', ['exact@1']],
    ['curly quotes', 'he said “it’s done” today', 'said "it\'s done"', ['exact@1']],
    ['quote marks round the whole quotation', 'he said it is done', '“said it is”', ['exact@1']],
    ['another number', 'he paid 600 dollars', 'he paid 500 dollars', ['different-number@1']],
    ['a number that is not there', 'he paid the dollars', 'he paid 500 the dollars', ['different-number@1']],
    ['a number in another place', 'on 3 May he paid all 500', 'on May 3 he paid all 500', ['different-number@1']],
    ['a letter in brackets', 'said the court will', '[t]he court will', ['punctuation@1']],
    ['words that the quotation leaves out', 'the court, on its own motion, will', 'the court … will', []],
    ['three dots in the text', 'the court ... will', 'the court … will', ['exact@1']],
    ['a repeated phrase', 'the lantern, the lantern fell', 'the lantern fell', ['exact@1']],
    ['near first, exact later', 'the tin, roof. And the tin roof', 'the tin roof', ['exact@1', 'punctuation@1']],
  ])('%s', (_name, text, quote, expected) => {
    expect(hits([chunk(1, text)], quote)).toEqual(expected);
  });

  it('has nothing to find in a quotation with no word', () => {
    expect(compileQuote(' … ” ')).toBeNull();
  });
});

it('gives the length of the text on each page', () => {
  const doc = buildDocumentText([chunk(1, '[Case: Roe]\n\nabcde'), chunk(3, 'xyz')]);
  expect([...doc.pageLengths]).toEqual([[1, 5], [3, 3]]);
});
