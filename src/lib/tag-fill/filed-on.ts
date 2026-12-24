/**
 * The filed date of a document, from the text of its first and last pages.
 *
 * Each kind of date has its own place, and only that place counts. A date
 * elsewhere mostly belongs to another filing, such as one bound into a record.
 */
import { dayOf } from '@/lib/filings/day';

export interface PageText {
  pageNumber: number;
  text: string;
}

export interface FiledDate {
  iso: string;
  source: 'stamp' | 'header' | 'receipt';
  pageNumber: number;
  excerpt: string;
}

const HEAD_PAGES = 2;
const TAIL_PAGES = 3;

const DATE = String.raw`(\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2})`;
const TIME = String.raw`\d{1,2}:\d{2}(?::\d{2})?`;

// A stamp is in capitals or title case. Lower-case "filed 1/2/2020" is the text
// talking about some other filing.
const STAMP = [
  String.raw`\b(?:FILED FOR RECORD|Filed [Ff]or Record)\s+(?:(?:ON|on)\s+)?${DATE}`,
  String.raw`\b(?:FILED|Filed):?\s+(?:(?:ON|on)\s+)?${DATE}`,
  String.raw`\b(?:FILED IN|Filed In)\s[\w\s.,']{3,80}?\s${DATE}`,
  String.raw`\b(?:COURT FILING DATE|Court Filing Date):?\s+${DATE}`,
  // Date and time, then the name and title of the clerk.
  String.raw`(?<!as of\s*)${DATE}\s+${TIME}\D{0,60}?\b(?:DISTRICT|COUNTY|District|County)\s+(?:CLERK|Clerk)\b`,
].map((re) => new RegExp(re, 'g'));

const HEADER = [new RegExp(String.raw`\b(?:Electronically\s+|E-?)Filed:?\s+(?:on\s+)?${DATE}`, 'gi')];

// The time of submission. "Status as of" is the delivery status, up to days later.
const RECEIPT = [new RegExp(String.raw`Timestamp\s*Submitted[\s\S]{0,300}?(?<!as\s*of\s*)${DATE}\s+${TIME}`, 'gi')];

/** The pages that can hold a filed date or a signature. */
export function edgePages(pageCount: number | null): number[] {
  const pages = new Set<number>();
  for (let n = 1; n <= Math.min(HEAD_PAGES, pageCount ?? HEAD_PAGES); n++) pages.add(n);
  if (pageCount) for (let n = Math.max(1, pageCount - TAIL_PAGES + 1); n <= pageCount; n++) pages.add(n);
  return [...pages].sort((a, b) => a - b);
}

/** The last pages, where the receipt and the signature are. */
export const lastPages = (pages: PageText[], pageCount: number | null) =>
  pages.filter((p) => pageCount && p.pageNumber > pageCount - TAIL_PAGES);

/** Every different filed date, best source first. More than one is a conflict. */
export function findFiledDates(
  pages: PageText[],
  { pageCount, isRecord }: { pageCount: number | null; isRecord: boolean },
): FiledDate[] {
  const found = new Map<string, FiledDate>();
  const look = (source: FiledDate['source'], rules: RegExp[], where: PageText[]) => {
    for (const { pageNumber, text } of where) {
      for (const m of rules.flatMap((re) => [...text.matchAll(re)])) {
        const iso = dayOf(m[1]);
        if (!iso || found.has(iso)) continue;
        const excerpt = text.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60).trim().replace(/\s+/g, ' ');
        found.set(iso, { iso, source, pageNumber, excerpt });
      }
    }
  };
  const head = pages.filter((p) => p.pageNumber <= HEAD_PAGES);
  // Take the headers out first: "E-FILED" also contains "FILED".
  const noHeader = head.map((p) => ({ ...p, text: HEADER.reduce((t, re) => t.replace(re, ' '), p.text) }));
  look('stamp', STAMP, noHeader);
  look('header', HEADER, head);
  // A record volume holds the receipts of other filings.
  if (!isRecord) look('receipt', RECEIPT, lastPages(pages, pageCount));
  return [...found.values()];
}
