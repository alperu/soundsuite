/**
 * The people of one case, and the check for doubles before a create. All data is invented.
 *
 * @jest-environment node
 */
type Row = Record<string, any>
let mockRows: Record<string, Row[]> = {}
const mockWhere: Record<string, Row> = {}
const mockCreate = jest.fn(async ({ data }: Row) => ({ id: 'p-new', ...data }))

jest.mock('@/lib/db/prisma', () => ({
  prisma: new Proxy({}, {
    get: (_t, table: string) => ({
      findMany: async ({ where }: Row = {}) => {
        if (where) mockWhere[table] = where
        return mockRows[table] ?? []
      },
      findUnique: async () => mockRows[table]?.[0] ?? null,
      create: mockCreate,
    }),
  }),
}))

import { POST } from '../route'
import { GET } from '../../cases/[id]/people/route'

const create = async (body: Row) => {
  const res = await POST({ json: async () => body } as any)
  return { status: res.status, body: await res.json() }
}

beforeEach(() => {
  mockCreate.mockClear()
  mockRows = { person: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'].map((id) => ({ id, displayName: `Sample ${id}` })) }
})

it('finds the people of a case in its lists, its filings and its roles', async () => {
  mockRows.case = [{ id: 'c1', tags: { plaintiffRefs: ['@p1', { _kind: 'ref', val: 'p2' }], note: 'p7' } }]
  mockRows.motion = [{ id: 'm1', judgeId: 'p3', tags: { movantRef: '@p1', respondingTo: 'p7' } }]
  mockRows.motionAttachment = [{ id: 'a1', tags: { authoredBy: '@p4' } }]
  mockRows.reportersRecord = [{ id: 'r1', tags: JSON.stringify({ reporterRef: '@p5' }) }]
  mockRows.personRole = [{ id: 'x', personId: 'p6' }]
  mockRows.clerksRecord = [{ id: 'k1', tags: { clerkRef: '@gone' } }]
  const res = await GET({} as any, { params: Promise.resolve({ id: 'c1' }) })
  expect(((await res.json()).personIds as string[]).sort()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6'])
  expect(mockWhere).toMatchObject({
    motion: { filing: { caseId: 'c1' } }, motionAttachment: { caseId: 'c1' }, reportersRecord: { caseId: 'c1' },
    personRole: { OR: [{ scopeKind: 'case', scopeId: 'c1' }, { scopeKind: 'motion', scopeId: { in: ['m1'] } }] },
  })
})

describe('create', () => {
  beforeEach(() => { mockRows.person = [{ id: 'p-jane', displayName: 'Jane Sample', tags: { person: true, lawyer: true } }] })

  it('gives the likely doubles and makes nobody', async () => {
    const { status, body } = await create({ displayName: 'Jane Q. Sample', checkDoubles: true })
    expect(status).toBe(409)
    expect(body).toMatchObject({ error: 'likely_doubles', matches: [{ persona: { id: 'p-jane', markers: ['person', 'lawyer'] } }] })
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it.each([
    ['a new name', { displayName: 'Omar Other', checkDoubles: true }],
    ['a caller that does not ask for the check', { displayName: 'Jane Q. Sample' }],
  ])('makes the person for %s', async (_what, body) => {
    expect((await create(body)).status).toBe(201)
    expect(mockCreate).toHaveBeenCalledTimes(1)
  })
})
