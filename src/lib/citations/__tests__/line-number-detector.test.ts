/** @jest-environment node */
/**
 * Golden tests for the transcript line detector
 * (docs/tasks/101-lock-rr-and-cr-citations.md). Its output goes into RR
 * citations, so a change here can change a brief.
 *
 * Every transcript line is SYNTHETIC (CLAUDE.md § Privacy).
 */

import { detectLineNumbers, detectTranscriptLines } from '../line-number-detector';

describe('detectLineNumbers', () => {
  it('reads a number and two or more spaces at the start of a line', () => {
    const text = ['10  Q.  Did you sign the lease?', '11  A.  I did.', '12      Q.  When?'].join('\n');
    expect(detectLineNumbers(text)).toEqual({ startLine: 10, endLine: 12 });
  });

  it('returns the lowest and highest number when the lines are out of order', () => {
    expect(detectLineNumbers('14  later\n10  earlier')).toEqual({ startLine: 10, endLine: 14 });
  });

  it('reads a number and one space before a known transcript word', () => {
    const text = ['3 Q. Did you sign the lease?', '4 A. I did.', '5 THE COURT: Go on.'].join('\n');
    expect(detectLineNumbers(text)).toEqual({ startLine: 3, endLine: 5 });
  });

  it('counts text lines below a header that holds all the numbers', () => {
    const text = '1 2 3 4 5 6 7 8 \nfirst line\nsecond line\nthird line';
    expect(detectLineNumbers(text)).toEqual({ startLine: 1, endLine: 3 });
  });

  it('returns the full header range when no text follows it', () => {
    expect(detectLineNumbers('1 2 3 4 5 6 7 8 ')).toEqual({ startLine: 1, endLine: 8 });
  });

  it('returns one lone number as a one-line range', () => {
    expect(detectLineNumbers('7  The witness was sworn.')).toEqual({ startLine: 7, endLine: 7 });
  });

  it('does not read a lone number on its own line, or before one space', () => {
    expect(detectLineNumbers('7\nThe witness was sworn.')).toEqual({});
    expect(detectLineNumbers('7 witnesses were sworn.')).toEqual({});
  });

  it('ignores numbers above 25', () => {
    expect(detectLineNumbers('26  not a transcript line\n40  not one either')).toEqual({});
  });

  it('returns nothing when the text has no numbers', () => {
    expect(detectLineNumbers('The witness was sworn.')).toEqual({});
    expect(detectLineNumbers('')).toEqual({});
  });
});

describe('detectTranscriptLines', () => {
  it('drops a lone number equal to the page number', () => {
    expect(detectTranscriptLines('7  The witness was sworn.', 7)).toEqual({});
    expect(detectTranscriptLines('CAUSE NO. 00-0000-XX\n7  The witness was sworn.', 7)).toEqual({});
  });

  it('keeps a lone number that is not the page number', () => {
    expect(detectTranscriptLines('12  The witness was sworn.', 7)).toEqual({ startLine: 12, endLine: 12 });
  });

  it('keeps a range that starts or ends at the page number', () => {
    expect(detectTranscriptLines('7  first\n8  second', 7)).toEqual({ startLine: 7, endLine: 8 });
    expect(detectTranscriptLines('6  first\n7  second', 7)).toEqual({ startLine: 6, endLine: 7 });
  });

  it('keeps the line when the page number is printed as well', () => {
    const one = { startLine: 1, endLine: 1 };
    expect(detectTranscriptLines("1\nCAUSE NO. 00-0000-XX\n1  REPORTER'S RECORD", 1)).toEqual(one);
    expect(detectTranscriptLines("1  VOLUME 2\n1  REPORTER'S RECORD", 1)).toEqual(one);
  });

  it('keeps line 1 of page 1 when a header holds all the numbers', () => {
    expect(detectTranscriptLines('1 2 3 4 5 6 7 8 \nfirst line', 1)).toEqual({ startLine: 1, endLine: 1 });
  });

  it('returns nothing when the text has no numbers', () => {
    expect(detectTranscriptLines('The witness was sworn.', 7)).toEqual({});
  });
});
