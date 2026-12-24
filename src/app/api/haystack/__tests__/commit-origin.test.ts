/**
 * The side of a filing follows its filer, as long as no side marker is stored.
 *
 * @jest-environment node
 */
process.env.HAYSTACK_API_KEY = 'test-key-xyz'

jest.mock('@/lib/db/prisma', () => ({ prisma: {} }))
jest.mock('@/lib/legal/kysely', () => ({ db: {} }))
jest.mock('@/lib/logger', () => {
  const l = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn().mockReturnThis() }
  return { LogLevel: { DEBUG: 'DEBUG', INFO: 'INFO', WARN: 'WARN', ERROR: 'ERROR' }, Logger: jest.fn(() => l), createLogger: jest.fn(() => l), logger: l }
})
jest.mock('@lancedb/lancedb', () => ({ Occur: {}, Operator: {}, rerankers: {} }))

import { prisma } from '@/lib/db/prisma'
import { commitEntity } from '../[op]/route'

const db = prisma as any
const PEOPLE: Record<string, any> = {
  'p-self': { id: 'p-self', displayName: 'Sam Sample', tags: { person: true, self: true } },
  'p-judge': { id: 'p-judge', displayName: 'Judge Sample', tags: { person: true, judge: true } },
}

let row: any
beforeEach(() => {
  row = { id: 'f1', caseId: 'c1', attachmentKind: 'order', authoredById: null, tags: { authoredBy: '@p-self' } }
  db.motionAttachment = {
    findUnique: jest.fn(async () => row),
    create: jest.fn(),
    update: jest.fn(async ({ data }: any) => (row = { ...row, ...data })),
  }
  db.person = {
    findUnique: jest.fn(async ({ where }: any) => PEOPLE[where.id] ?? null),
    findMany: jest.fn(async ({ where }: any) => where.id.in.map((id: string) => PEOPLE[id]).filter(Boolean)),
  }
  db.case = { findMany: jest.fn(async () => []) }
  db.personRole = { findFirst: jest.fn(async () => null) }
  db.$queryRaw = jest.fn(async () => [{ id: 'p-self' }])
})

async function save(patch: Record<string, unknown>) {
  const result = await commitEntity({ id: 'f1', kind: 'order', patch })
  if (!result.ok) throw new Error(result.errGridJson)
  return result.row
}

it('a one-tag save stores no side marker, so a later change of filer moves the side', async () => {
  expect((await save({ orderType: 'scheduling' })).origin).toBe('selfFiled')
  expect(row.tags).toEqual({ authoredBy: '@p-self', orderType: 'scheduling' })

  const after = await save({ authoredBy: '@p-judge' })
  expect(after.origin).toBe('courtIssued')
  expect(after.selfFiled).toBeUndefined()
})

it('uses the filer in the tag, not the one in the column', async () => {
  row.authoredById = 'p-self'
  const after = await save({ authoredBy: '@p-judge' })
  expect(after.origin).toBe('courtIssued')
})

it('a motion gets a filer name and a side', async () => {
  db.motion = {
    findUnique: jest.fn(async () => ({ id: 'm1', caseId: 'c1', tags: {} })),
    create: jest.fn(),
    update: jest.fn(async ({ data }: any) => ({ id: 'm1', caseId: 'c1', ...data })),
  }
  const result = await commitEntity({ id: 'm1', kind: 'motion', patch: { authoredBy: '@p-self' } })
  if (!result.ok) throw new Error(result.errGridJson)
  expect(result.row.authoredByLabel).toContain('Sam Sample')
  expect(result.row.origin).toBe('selfFiled')
})

it('shows the name of the judge who signed an order', async () => {
  expect((await save({ signedBy: '@p-judge' })).signedByLabel).toContain('Judge Sample')
})

it('stores a side marker that the user set by hand', async () => {
  expect((await save({ opposingFiled: true })).origin).toBe('opposingFiled')
  expect(row.tags.opposingFiled).toBe(true)
})

it('removes a tag that the patch clears with null', async () => {
  await save({ orderType: 'scheduling' })
  await save({ orderType: null })
  expect(row.tags).toEqual({ authoredBy: '@p-self' })
})
