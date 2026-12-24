/**
 * Which date on which page is the filed date.
 *
 * @jest-environment node
 */
import { edgePages, findFiledDates } from '../filed-on';

const filing = (pages: Record<number, string>, isRecord = false) =>
  findFiledDates(
    Object.entries(pages).map(([n, text]) => ({ pageNumber: Number(n), text })),
    { pageCount: Math.max(...Object.keys(pages).map(Number)), isRecord },
  ).map((f) => `${f.iso} ${f.source} ${f.pageNumber}`);

const RECEIPT = 'Name Email Timestamp Submitted Status\nJane Sample jane@example.com 1/2/2020 8:48:48 AM SENT';

describe('court stamp', () => {
  it.each([
    ['FILED 1/2/2020 sample'],
    ['FILED: 1/2/2020 sample'],
    ['Filed for Record on 1/2/2020'],
    ['FILED 2020-01-02'],
    ['FILED IN THE DISTRICT COURT 1/2/2020'],
    ['FILED IN 1st COURT OF EXAMPLES 1/2/2020'],
    ['FILED IN\n1st COURT OF EXAMPLES\nSAMPLE CITY, TEXAS\n1/2/2020 3:04:05 PM\nJANE SAMPLE\nClerk'],
    ['1/2/2020 3:04 PM\nJane Q. Sample\nDistrict Clerk\nSample County'],
    ['Court Filing Date: 1/2/2020'],
  ])('reads %j', (text) => {
    expect(filing({ 1: text })).toEqual(['2020-01-02 stamp 1']);
  });

  it('reads page 2, and no page after it', () => {
    expect(filing({ 1: 'sample', 2: 'FILED 1/2/2020' })).toEqual(['2020-01-02 stamp 2']);
    expect(filing({ 1: 'sample', 3: 'FILED 1/2/2020', 9: 'sample' })).toEqual([]);
  });

  it('ignores a date that the text only talks about', () => {
    expect(filing({ 1: 'the motion that was filed 1/2/2020 by Omar Sample' })).toEqual([]);
  });

  it('ignores a day that does not exist', () => {
    expect(filing({ 1: 'FILED 13/45/2020' })).toEqual([]);
  });
});

it('reads an e-filing header, below a stamp in rank', () => {
  expect(filing({ 1: 'Electronically Filed 1/2/2020 3:04 PM' })).toEqual(['2020-01-02 header 1']);
  expect(filing({ 1: 'E-FILED: 1/2/2020' })).toEqual(['2020-01-02 header 1']);
  expect(filing({ 1: 'E-FILED 1/2/2020 FILED 1/2/2020' })).toEqual(['2020-01-02 stamp 1']);
});

describe('e-filing receipt', () => {
  it('reads the submitted time on the last 3 pages', () => {
    expect(filing({ 1: 'sample', 78: RECEIPT, 80: 'sample' })).toEqual(['2020-01-02 receipt 78']);
    expect(filing({ 1: 'sample', 77: RECEIPT, 80: 'sample' })).toEqual([]);
  });

  it('does not take the date of the delivery status', () => {
    expect(filing({ 5: 'Status as of 1/9/2020 8:54 AM CST' })).toEqual([]);
    expect(filing({ 5: `${RECEIPT}\nStatus as of 1/9/2020 8:54 AM CST` })).toEqual(['2020-01-02 receipt 5']);
  });

  it('gives both dates when the stamp has another one', () => {
    expect(filing({ 1: 'FILED 1/5/2020', 9: RECEIPT })).toEqual(['2020-01-05 stamp 1', '2020-01-02 receipt 9']);
  });
});

it('never takes the date of service or of a signature', () => {
  const text =
    'CERTIFICATE OF SERVICE\nI served this motion on all parties on 1/2/2020.\n/s/ Jane Sample 1/2/2020\nSIGNED 1/2/2020';
  expect(filing({ 1: text })).toEqual([]);
});

it('reads only pages 1 and 2 of a record volume', () => {
  const pages = { 1: 'FILED 1/5/2020', 40: 'FILED 3/3/2018', 41: RECEIPT };
  expect(filing(pages, true)).toEqual(['2020-01-05 stamp 1']);
  expect(filing({ ...pages, 1: 'sample' }, true)).toEqual([]);
});

it('lists the pages to read', () => {
  expect(edgePages(80)).toEqual([1, 2, 78, 79, 80]);
  expect(edgePages(4)).toEqual([1, 2, 3, 4]);
  expect(edgePages(1)).toEqual([1]);
  expect(edgePages(null)).toEqual([1, 2]);
});
