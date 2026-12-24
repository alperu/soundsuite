/**
 * Merge and delete of a person follow the tags. All data is invented.
 *
 * @jest-environment node
 */
jest.mock('@/lib/haystack-client', () => ({}))
jest.mock('@/lib/indexed-db', () => ({}))

type Row = Record<string, any>
const TABLES = [
  'person', 'case', 'motion', 'motionAttachment', 'motionEvent', 'hearing', 'clerksRecord', 'reportersRecord', 'personRole',
]
const mockDb: Record<string, any> = { rows: {} as Record<string, Row[]>, failOn: '' }
const hit = (row: Row, where: Row = {}) =>
  Object.entries(where).every(([k, v]) => (v?.in ? v.in.includes(row[k]) : row[k] === v))
for (const t of TABLES) {
  const rows = () => mockDb.rows[t] as Row[]
  mockDb[t] = {
    findUnique: async ({ where }: Row) => rows().find((r) => hit(r, where)) ?? null,
    findMany: async ({ where }: Row = {}) => rows().filter((r) => hit(r, where)).map((r) => ({ ...r })),
    count: async ({ where }: Row = {}) => rows().filter((r) => hit(r, where)).length,
    update: async ({ where, data }: Row) => {
      if (mockDb.failOn === t) throw new Error('disk full')
      return Object.assign(rows().find((r) => hit(r, where))!, data)
    },
    updateMany: async ({ where, data }: Row) => {
      const found = rows().filter((r) => hit(r, where))
      found.forEach((r) => Object.assign(r, data))
      return { count: found.length }
    },
    delete: async ({ where }: Row) => { mockDb.rows[t] = rows().filter((r) => !hit(r, where)) },
    deleteMany: async ({ where }: Row) => {
      const before = rows().length
      mockDb.rows[t] = rows().filter((r) => !hit(r, where))
      return { count: before - rows().length }
    },
  }
}
mockDb.$transaction = async (fn: (tx: unknown) => unknown) => {
  const copy = structuredClone(mockDb.rows)
  try { return await fn(mockDb) } catch (e) { mockDb.rows = copy; throw e }
}
jest.mock('@/lib/db/prisma', () => ({ get prisma() { return mockDb } }))

import { POST as MERGE } from '../merge/route'
import { DELETE } from '../[id]/route'
import { GET as LINKS } from '../[id]/links/route'
import { movePerson, PERSON_COLUMNS } from '@/lib/personas/links'
import { inlineRefLabels } from '@/lib/haystack/refs'
import { TAG_SPEC_BY_KIND } from '@/components/case/tag-spec'

const merge = async () => {
  const res = await MERGE({ json: async () => ({ keepId: 'A', mergeIds: ['B'] }) } as any)
  return { status: res.status, body: await res.json() }
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const add = (table: string, row: Row) => mockDb.rows[table].push({ tags: {}, ...row })

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {})
  mockDb.failOn = ''
  mockDb.rows = Object.fromEntries(TABLES.map((t) => [t, []]))
  add('person', { id: 'A', displayName: 'Jane Example' })
  add('person', { id: 'B', displayName: 'J. Example' })
})

describe('merge', () => {
  it('moves every tag and column, in each shape, and leaves the rest', async () => {
    add('motionAttachment', { id: 'a1', authoredById: 'B', tags: { authoredBy: '@B', title: 'B', volume: 2 } })
    add('motionAttachment', { id: 'a2', tags: { authoredBy: { _kind: 'ref', val: 'B', dis: 'J. Example' }, authoredByLabel: 'J. Example' } })
    add('motion', { id: 'm1', judgeId: 'B', tags: { signedBy: 'B', respondingTo: 'B', movantRefV: '{"_kind":"ref","val":"B"}' } })
    add('case', { id: 'c1', tags: { plaintiffRefs: ['@A', { _kind: 'ref', val: 'B' }, '@C', 'B'] } })
    add('reportersRecord', { id: 'r1', reporterId: 'B', volume: 3, supplemental: true, tags: JSON.stringify({ reporterRef: '@B', volume: 3 }) })
    add('personRole', { id: 'pr1', personId: 'B', tags: { personRef: '@person-B' } })
    // Fill the name cache with the old name.
    await inlineRefLabels({ authoredBy: '@B' }, 'MotionAttachment')

    const { status, body } = await merge()
    expect(status).toBe(200)
    expect(body).toMatchObject({ kept: 'A', rolesReassigned: 1, personsDeleted: 1, recordsChanged: 6 })
    const { rows } = mockDb
    expect(rows.motionAttachment[0]).toMatchObject({ authoredById: 'A', tags: { authoredBy: '@A', title: 'B', volume: 2 } })
    expect(rows.motionAttachment[1].tags).toEqual({ authoredBy: { _kind: 'ref', val: 'A' } })
    // `respondingTo` points at a filing, so a plain "B" there is not this person.
    expect(rows.motion[0]).toMatchObject({ judgeId: 'A', tags: { signedBy: '@A', respondingTo: 'B', movantRefV: '{"_kind":"ref","val":"A"}' } })
    expect(rows.case[0].tags.plaintiffRefs).toEqual(['@A', '@C'])
    expect(rows.reportersRecord[0]).toMatchObject({ reporterId: 'A', volume: 3, supplemental: true, tags: { reporterRef: '@A', volume: 3 } })
    expect(rows.personRole[0]).toMatchObject({ personId: 'A', tags: { personRef: '@A' } })
    expect(await inlineRefLabels({ authoredBy: rows.motionAttachment[0].tags.authoredBy }, 'MotionAttachment')).toMatchObject({
      authoredByLabel: 'Jane Example',
    })
    expect((await inlineRefLabels({ authoredBy: '@B' }, 'MotionAttachment')).authoredByLabel).toBe('(missing)')
  })

  it.each(Object.entries(PERSON_COLUMNS).flatMap(([t, cs]) => cs.map((c) => [t, c])))('moves %s.%s', async (table, column) => {
    add(table, { id: 'x', [column]: 'B' })
    await merge()
    expect(mockDb.rows[table][0][column]).toBe('A')
  })

  it('changes nothing when one update fails', async () => {
    add('motion', { id: 'm1', judgeId: 'B' })
    add('reportersRecord', { id: 'r1', reporterId: 'B' })
    const before = structuredClone(mockDb.rows)
    mockDb.failOn = 'reportersRecord'
    expect((await merge()).status).toBe(500)
    expect(mockDb.rows).toEqual(before)
  })

  it('knows every person tag of the panel', () => {
    const names = new Set(Object.values(TAG_SPEC_BY_KIND).flat().filter((s) => s.refTarget === 'person').map((s) => s.name))
    expect(names.size).toBeGreaterThan(20)
    const from = new Set(['B'])
    expect([...names].filter((n) => movePerson(n, 'B', from, 'A') !== '@A')).toEqual([])
  })
})

describe('delete', () => {
  const del = async () => {
    const res = await DELETE({} as any, ctx('B'))
    return { status: res.status, body: await res.json() }
  }

  it('refuses a person that one tag holds', async () => {
    add('motionAttachment', { id: 'a1', tags: { authoredBy: '@B' } })
    expect(await del()).toMatchObject({ status: 409, body: { error: 'persona_in_use', count: 1, message: expect.stringContaining('merge instead') } })
    expect(mockDb.rows.person).toHaveLength(2)
    expect(await (await LINKS({} as any, ctx('B'))).json()).toEqual({ records: 1, filings: 1 })
  })

  it('deletes a person that nothing holds', async () => {
    add('motionAttachment', { id: 'a1', tags: { authoredBy: '@A' } })
    expect((await del()).status).toBe(200)
    expect(mockDb.rows.person.map((p: Row) => p.id)).toEqual(['A'])
  })
})
