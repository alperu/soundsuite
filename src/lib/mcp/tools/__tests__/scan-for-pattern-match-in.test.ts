/** @jest-environment node */
/**
 * A scan row says where its match is (docs/tasks/85-scan-matches-added-text.md).
 *
 * The indexer puts a context line before the page text of a chunk. A phrase
 * found only there is not on the page, so it must never look like a quotation.
 *
 * Every name and passage is SYNTHETIC (CLAUDE.md § Privacy).
 */

import { ScanForPatternTool } from '../scan-for-pattern';
import type { ToolConfigEntry, ToolExecutionContext } from '../../tool-types';

const CONFIG: ToolConfigEntry = { enabled: true, settings: {}, rateLimitPerMinute: 0 };
const CONTEXT = '[Case: Roe v. Doe | Filing: Motion | Summary: The amber ledger [sealed] was lost]\n\n';
const WARNING = /context line/i;

function makeContext(texts: string[]): ToolExecutionContext {
  const rows = texts.map((text, i) => ({
    chunkId: `chunk-${i}`,
    text,
    score: 0,
    metadata: { documentId: 'doc-1', caseId: 'case-1', pageNumber: i + 1, chunkIndex: i, isExhibit: false },
  }));
  return {
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    vectorStore: {
      search: jest.fn(async ({ limit }: any) => rows.slice(0, limit)),
      scanTextColumn: jest.fn(async ({ limit, offset = 0 }: any) => rows.slice(offset, offset + limit)),
    },
    database: {
      case: { findUnique: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      filing: { findMany: jest.fn().mockResolvedValue([]) },
      motion: { findMany: jest.fn().mockResolvedValue([]) },
      document: {
        findUnique: jest.fn().mockResolvedValue({ fileName: 'motion.pdf', filing: null, case: null }),
        findMany: jest.fn().mockResolvedValue([]),
      },
    },
  } as unknown as ToolExecutionContext;
}

const scan = (texts: string[], params: any): Promise<any> =>
  (new ScanForPatternTool() as any).executeImpl(params, makeContext(texts), CONFIG);

const hits = (res: any) => res.results.map((r: any) => [r.page, r.match, r.matchIn]);

describe('scan_for_pattern — matchIn', () => {
  it('prefers the page text, and marks a row that matched only in the added line', async () => {
    const res = await scan(
      [`${CONTEXT}The violet harbor lease ended.`, `${CONTEXT}Nothing else was said.`],
      { pattern: '\\bamber ledger\\b|\\bviolet harbor\\b', limit: 50 },
    );
    expect(hits(res)).toEqual([
      [1, 'violet harbor', 'page'],
      [2, 'amber ledger', 'context'],
    ]);
    expect(res.warnings.join(' ')).toMatch(WARNING);
    expect(res.warnings.join(' ')).toContain('1 of the 2 rows');
  });

  it('does the same on a full scan', async () => {
    const res = await scan([`${CONTEXT}Nothing else was said.`], { pattern: '[Aa]mber', limit: 50 });
    expect(res.strategy).toBe('full-scan');
    expect(hits(res)).toEqual([[1, 'amber', 'context']]);
    expect(res.warnings.join(' ')).toMatch(WARNING);
  });

  it('adds only matchIn when every hit is in the page text', async () => {
    const res = await scan(
      [`${CONTEXT}The violet harbor lease ended.`, 'A violet harbor, with no added line.'],
      { pattern: '\\bviolet harbor\\b', limit: 50 },
    );
    expect(hits(res)).toEqual([
      [1, 'violet harbor', 'page'],
      [2, 'violet harbor', 'page'],
    ]);
    expect(res.warnings.join(' ')).not.toMatch(WARNING);
    // The returned text is still the whole chunk.
    expect(res.results[0].text.startsWith(CONTEXT)).toBe(true);
  });

  it('slices the raw page text when folding changes its length', async () => {
    const res = await scan(
      ['[Summary: a — “quoted” ﬁling]\n\nThe ﬁrst “violet harbor” lease.'],
      { pattern: '"violet harbor"', limit: 50 },
    );
    expect(hits(res)).toEqual([[1, '“violet harbor”', 'page']]);
  });

  it('checks the line break in the page text, not in the added line', async () => {
    const res = await scan(
      ['[Summary: The violet harbor lease]\n\n9  the violet\n10  harbor lease ended'],
      { pattern: 'violet harbor', limit: 50 },
    );
    expect(hits(res)).toEqual([[1, 'violet\n10  harbor', 'page']]);
    expect(res.warnings.join(' ')).toMatch(/spans a printed transcript line number/);
  });

  it('marks a match that runs over the end of the added line as context', async () => {
    const res = await scan([`${CONTEXT}Nothing else was said.`], { pattern: 'lost\\]\\s+Nothing', limit: 50 });
    expect(res.results).toHaveLength(1);
    expect(res.results[0].matchIn).toBe('context');
  });

  it.each([[{ pattern: 'witness lied|amber ledger' }], [{ patterns: ['witness lied', 'amber ledger'] }]])(
    'marks a match in the comment of a reader as context: %j', async (params) => {
      const annotations = JSON.stringify([{ type: 'comment', author: 'A. Reader', comment: 'the witness lied', coveredText: 'x' }]);
      const text = `[COMMENT by A. Reader] the witness lied\n${CONTEXT}Nothing else was said.`;
      const context = makeContext([text]);
      const { scanTextColumn, search } = context.vectorStore as any;
      for (const read of [scanTextColumn, search]) {
        const plain = read.getMockImplementation();
        read.mockImplementation(async (o: any) =>
          (await plain(o)).map((r: any) => ({ ...r, metadata: { ...r.metadata, annotations } })));
      }
      const res = await (new ScanForPatternTool() as any).executeImpl(params, context, CONFIG);
      if (res.phrases) {
        expect(res.phrases.map((p: any) => [p.count, p.contextOnly])).toEqual([[0, 1], [0, 1]]);
      } else {
        expect(res.results.map((r: any) => r.matchIn)).toEqual(['context']);
      }
    });

  it('looks in the page text first for an unverified keyword row', async () => {
    const res = await scan(
      [`${CONTEXT}The ledger is violet.`, `${CONTEXT}Nothing else was said.`],
      { pattern: 'ledger missing', mode: 'keyword', limit: 50 },
    );
    expect(hits(res)).toEqual([
      [1, 'ledger', 'page'],
      [2, 'ledger', 'context'],
    ]);
  });
});
