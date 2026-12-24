/**
 * Search for the person who filed, and for the filed date. All data is invented.
 *
 * @jest-environment node
 */
jest.mock('@/lib/db/prisma', () => ({ prisma: {} }))
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => '/tmp/no-such-index' }))
jest.mock('@lancedb/lancedb', () => ({ rerankers: {}, Occur: {}, Operator: {} }))

import { parseBooleanQuery } from '../boolean-query'
import { extractFieldFilters, resolvePrismaFilters } from '../boolean-to-fts'
import { buildHaystackFilter } from '../haystack-query-builder'
import { interpretQuery } from '../freetext-interpreter'

type Row = Record<string, any>
let rows: Record<string, Row[]>
const hit = (value: unknown, want: any): boolean => {
  if (want === null || typeof want !== 'object') return value === want
  return Object.entries(want).every(([op, v]: [string, any]) =>
    op === 'in' ? v.includes(value) : value != null && (op === 'gte' ? (value as Date) >= v : (value as Date) < v))
}
const client = new Proxy({}, {
  get: (_t, table: string) => ({
    findMany: async ({ where = {} }: Row = {}) =>
      (rows[table] ?? []).filter((r) => Object.entries(where).every(([k, v]) => hit(r[k], v))),
  }),
}) as any
const where = async (query: string) => {
  const parsed = parseBooleanQuery(query)
  if (!parsed.ok) throw new Error(parsed.error)
  const { prismaRequests, whereClauses } = extractFieldFilters(parsed.ast)
  return [...whereClauses, ...(await resolvePrismaFilters(prismaRequests, client)).whereClauses]
}
const ref = (val: string) => ({ _kind: 'ref', val })
const day = (d: string) => new Date(`${d}T00:00:00.000Z`)

beforeEach(() => {
  rows = {
    person: [{ id: 'p1', displayName: 'Jane Example' }, { id: 'p2', displayName: 'Omar Sample' }],
    filing: [
      { id: 'm1', filingType: 'Motion', filingDate: day('2020-01-02') },
      { id: 'n1', filingType: 'Notice', filingDate: day('2020-01-03') },
      { id: 'n2', filingType: 'Notice', filingDate: null },
      { id: 'cr', filingType: "Clerk's Record", filingDate: day('2020-02-01') },
    ],
    motion: [
      { id: 'm1', caseId: 'c1', tags: { movantRef: ref('p1'), authoredBy: '@p1' } },
      // The tag wins over the old column.
      { id: 'm2', caseId: 'c2', movantId: 'p1', tags: { movantRef: '@p2' } },
      { id: 'm3', caseId: 'c3', judgeId: 'p1', tags: '{}' },
      // The hidden row of notice n2 is not the notice's own.
      { id: 'n2', caseId: 'c1', tags: { authoredBy: '@p1' } },
    ],
    motionAttachment: [
      { id: 'n1', authoredById: 'p1', tags: {} },
      { id: 'n2', authoredById: 'p1', tags: { authoredBy: ref('p2') } },
    ],
    clerksRecord: [{ id: 'cr', tags: { authoredBy: ref('p2') } }],
    reportersRecord: [],
  }
})

describe('the people of a motion', () => {
  it.each([
    ['movantRef==@p1', "case_id IN ('c1')"],
    ['movant==@p2', "case_id IN ('c2')"],
    ['movantRef!=@p1', "case_id NOT IN ('c1')"],
    ['judge==@p1', "case_id IN ('c3')"],
    ['respondentRef==@p1', "case_id = '__no_match__'"],
    ['movantRef->displayName=="Omar Sample"', "case_id IN ('c2')"],
    ['case->movant->name=="Jane Example"', "case_id IN ('c1')"],
  ])('%s', async (query, clause) => expect(await where(query)).toEqual([clause]))
})

describe('filed by finds filings', () => {
  it.each([
    ['filedBy==@p1', "filing_id IN ('m1', 'n1')"],
    ['authoredBy==@p2', "filing_id IN ('n2', 'cr')"],
    ['filedBy->displayName=="Jane Example"', "filing_id IN ('m1', 'n1')"],
    ['filedBy!=@p1', "filing_id NOT IN ('m1', 'n1')"],
    ['filedBy==@p9', "filing_id = '__no_match__'"],
  ])('%s', async (query, clause) => expect(await where(query)).toEqual([clause]))
})

// A person under "or" is a plain text search, as before. No id may reach the wrong column.
it.each(['filedBy==@p1 or judge==@p1', 'filedBy==@p1 or filedBy==@p2'])('%s makes no clause', async (query) => {
  expect(await where(query)).toEqual([])
})

describe('filed on reads the date of the filing', () => {
  it.each([
    ['filedOn==2020-01-02', "filing_id IN ('m1')"],
    ['filedOn==01/02/2020', "filing_id IN ('m1')"],
    ['filedOn!=2020-01-02', "filing_id NOT IN ('m1')"],
    ['filedOn>2020-01-02', "filing_id IN ('n1', 'cr')"],
    ['filedAfter==2020-01-03', "filing_id IN ('n1', 'cr')"],
    ['filedBefore==2020-01-03', "filing_id IN ('m1', 'n1')"],
    ['not filedOn==2020-01-02', "filing_id NOT IN ('m1')"],
    ['filedOn==2021-01-01', "filing_id = '__no_match__'"],
    ['filedOn==2020-02-30', "filing_id = '__no_match__'"],
  ])('%s', async (query, clause) => expect(await where(query)).toEqual([clause]))

  it('from the chips too, with no search for the word "motionEvent"', async () => {
    const { filter } = buildHaystackFilter([
      { key: 'filedAfter', value: '2020-01-03' },
      { key: 'filedBefore', value: '2020-01-31' },
      { key: 'filedBy', value: 'p1' },
    ])
    expect(filter).toBe('filingDate>=2020-01-03 and filingDate<=2020-01-31 and authoredBy==@p1')
    expect(await where(filter)).toEqual([
      "filing_id IN ('n1', 'cr')", "filing_id IN ('m1', 'n1')", "filing_id IN ('m1', 'n1')",
    ])
  })
})

it('free text: "filed by" a person gives a filter that finds the filings', async () => {
  const { compiledFilter, chips } = await interpretQuery('motions filed by Jane Example', {
    personIndex: [{ id: 'p1', displayName: 'Jane Example', intrinsicTags: { lawyer: true } }],
    caseIndex: [],
    now: new Date('2026-05-20T00:00:00Z'),
  })
  expect(compiledFilter).toContain('authoredBy==@p1')
  expect(await where('authoredBy==@p1')).toEqual(["filing_id IN ('m1', 'n1')"])
  expect(chips).toContainEqual({ key: 'filedBy', value: '@p1', label: 'Jane Example' })
})
