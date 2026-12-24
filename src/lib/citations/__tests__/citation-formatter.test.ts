/** @jest-environment node */
/**
 * Golden tests for RR and CR citations (docs/tasks/101-lock-rr-and-cr-citations.md).
 *
 * These strings go into briefs. Do not change an expected value to make a test
 * pass: a correct record citation must never change.
 *
 * Every case number is SYNTHETIC (CLAUDE.md § Privacy).
 */

import { getCitationFormatter, type CitationInput } from '../citation-formatter';

const CASE_NUMBER = '00-0000-XX';
const CR = "Clerk's Record";
const RR = "Reporter's Record";

const texas = getCitationFormatter({ state: 'Texas' });

const GOLDEN: Array<[name: string, input: CitationInput, short: string, type: string]> = [
  // Clerk's record
  ['CR, one volume', { filingType: CR, volumeNumber: 1, totalVolumes: 1, pageNumber: 20 }, 'CR 20', 'CR'],
  ['CR, volume count unknown', { filingType: CR, volumeNumber: 2, pageNumber: 20 }, 'CR 20', 'CR'],
  ['CR, volume 2 of 3', { filingType: CR, volumeNumber: 2, totalVolumes: 3, pageNumber: 140 }, '2 CR 140', 'CR'],
  ['CR, 3 volumes, no volume number', { filingType: CR, totalVolumes: 3, pageNumber: 140 }, '1 CR 140', 'CR'],
  ['CR, line numbers are never shown', { filingType: CR, pageNumber: 20, lineStart: 3, lineEnd: 9 }, 'CR 20', 'CR'],
  ['CR, first supplement, no order', { filingType: CR, pageNumber: 20, isSupplemental: true }, 'Supp. CR 20', 'Supp. CR'],
  ['CR, first supplement, order 1', { filingType: CR, pageNumber: 20, isSupplemental: true, supplementalOrder: 1 }, 'Supp. CR 20', 'Supp. CR'],
  ['CR, second supplement', { filingType: CR, pageNumber: 20, isSupplemental: true, supplementalOrder: 2 }, '2nd Supp. CR 20', 'Supp. CR'],
  ['CR, third supplement', { filingType: CR, pageNumber: 20, isSupplemental: true, supplementalOrder: 3 }, '3rd Supp. CR 20', 'Supp. CR'],
  ['CR, seventh supplement', { filingType: CR, pageNumber: 20, isSupplemental: true, supplementalOrder: 7 }, '7th Supp. CR 20', 'Supp. CR'],
  ['CR, second supplement, volume 2 of 3', { filingType: CR, volumeNumber: 2, totalVolumes: 3, pageNumber: 20, isSupplemental: true, supplementalOrder: 2 }, '2 2nd Supp. CR 20', 'Supp. CR'],
  ['CR, an order without the supplemental mark', { filingType: CR, pageNumber: 20, supplementalOrder: 2 }, 'CR 20', 'CR'],

  // Reporter's record
  ['RR, one volume, no lines', { filingType: RR, volumeNumber: 1, totalVolumes: 1, pageNumber: 23 }, 'RR 23', 'RR'],
  ['RR, one line', { filingType: RR, pageNumber: 23, lineStart: 10 }, 'RR 23:10', 'RR'],
  ['RR, start and end are the same line', { filingType: RR, pageNumber: 23, lineStart: 10, lineEnd: 10 }, 'RR 23:10', 'RR'],
  ['RR, a line range', { filingType: RR, pageNumber: 23, lineStart: 10, lineEnd: 14 }, 'RR 23:10-14', 'RR'],
  ['RR, volume 2 of 3, no lines', { filingType: RR, volumeNumber: 2, totalVolumes: 3, pageNumber: 23 }, '2 RR 23', 'RR'],
  ['RR, volume 2 of 3, a line range', { filingType: RR, volumeNumber: 2, totalVolumes: 3, pageNumber: 23, lineStart: 10, lineEnd: 14 }, '2 RR 23:10-14', 'RR'],
  ['RR, first supplement', { filingType: RR, pageNumber: 23, isSupplemental: true, supplementalOrder: 1 }, 'Supp. RR 23', 'Supp. RR'],
  ['RR, second supplement, volume 2 of 3, a line range', { filingType: RR, volumeNumber: 2, totalVolumes: 3, pageNumber: 23, lineStart: 10, lineEnd: 14, isSupplemental: true, supplementalOrder: 2 }, '2 2nd Supp. RR 23:10-14', 'Supp. RR'],

  // Short names of the two filing types
  ['the type "CR"', { filingType: 'CR', pageNumber: 5 }, 'CR 5', 'CR'],
  ['the type "RR"', { filingType: 'RR', pageNumber: 5 }, 'RR 5', 'RR'],
];

describe('Texas appellate record citations', () => {
  it.each(GOLDEN)('%s, without a case number', (_name, input, short, type) => {
    expect(texas.format(input)).toEqual({ full: short, short, type });
  });

  it.each(GOLDEN)('%s, with a case number', (_name, input, short, type) => {
    expect(texas.format({ ...input, caseNumber: CASE_NUMBER })).toEqual({
      full: `${CASE_NUMBER} ${short}`,
      short,
      type,
    });
  });
});
