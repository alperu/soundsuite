/**
 * One filed date: the tag (or the Clerk's Record column), `Filing.filingDate`
 * and the scope graph must agree after a save.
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
const invalidateCaseFilings = jest.fn(async () => undefined)
jest.mock('@/services/filings-cache', () => ({
  FilingsCacheService: jest.fn(() => ({ invalidateCaseFilings })),
}))
jest.mock('@/lib/sse-events', () => ({ publishFilingEvent: jest.fn(async () => undefined) }))

import { NextRequest } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import { loadScopeCases } from '@/lib/scope/scope-graph-data'
import { commitEntity } from '../[op]/route'
import { POST as createFiling } from '../../cases/[id]/filings/route'
import { PATCH as patchFiling } from '../../cases/[id]/filings/[filingId]/route'

const db = prisma as any
const TABLES = ['case', 'filing', 'document', 'motion', 'motionAttachment', 'clerksRecord', 'reportersRecord', 'person', 'personRole']

/** A small in-memory client: enough of Prisma for these reads and writes. */
function table(rows: any[]) {
  const find = (id: string) => rows.find((r) => r.id === id) ?? null
  return {
    rows,
    findUnique: jest.fn(async ({ where }: any) => (where.id ? find(where.id) : null)),
    findFirst: jest.fn(async ({ where }: any) => (typeof where?.id === 'string' ? find(where.id) : null)),
    findMany: jest.fn(async () => rows),
    create: jest.fn(async ({ data }: any) => {
      const row = { id: `new-${rows.length}`, ...data }
      rows.push(row)
      return row
    }),
    update: jest.fn(async ({ where, data }: any) => Object.assign(find(where.id), data)),
  }
}

const KINDS = [
  ['motion', 'Motion', 'motion'],
  ['notice', 'Notice', 'motionAttachment'],
  ['clerksRecord', "Clerk's Record", 'clerksRecord'],
  ['reportersRecord', "Reporter's Record", 'reportersRecord'],
] as const

function seed(filingType: string, model: string, tags: Record<string, unknown> = {}) {
  for (const t of TABLES) db[t] = table([])
  db.case.rows.push({ id: 'c1', name: 'Sample v. Sample', caseNumber: null, path: '/tmp/none' })
  db.filing.rows.push({ id: 'f1', caseId: 'c1', filingType, title: 'motion.pdf', filingDate: null })
  db[model].rows.push({ id: 'f1', caseId: 'c1', tags })
  db.$queryRaw = jest.fn(async () => [])
  db.$transaction = jest.fn(async (fn: any) => fn(db))
}
const filingDay = () => db.filing.rows[0].filingDate?.toISOString() ?? null
const graphDay = async () => (await loadScopeCases(db, { caseId: 'c1' }))[0].filings[0].filingDate

async function save(kind: string, patch: Record<string, unknown>) {
  const result = await commitEntity({ id: 'f1', kind, patch })
  if (!result.ok) throw new Error(result.errGridJson)
  return result.row
}

beforeEach(() => invalidateCaseFilings.mockClear())

describe.each(KINDS)('filedOn on a %s', (kind, filingType, model) => {
  beforeEach(() => seed(filingType, model))

  it('sets the row, the filing and the scope graph, in one transaction', async () => {
    await save(kind, { filedOn: '2020-01-02' })
    const row = db[model].rows[0]
    if (model === 'clerksRecord') expect(row.filedOn.toISOString()).toBe('2020-01-02T00:00:00.000Z')
    else expect(row.tags.filedOn).toBe('2020-01-02')
    expect(filingDay()).toBe('2020-01-02T00:00:00.000Z')
    expect(await graphDay()).toBe('2020-01-02T00:00:00.000Z')
    expect(db.$transaction).toHaveBeenCalledTimes(1)
    expect(invalidateCaseFilings).toHaveBeenCalledWith('c1')
  })

  it('clears both', async () => {
    await save(kind, { filedOn: '2020-01-02' })
    await save(kind, { filedOn: null })
    expect(db[model].rows[0].filedOn ?? db[model].rows[0].tags.filedOn ?? null).toBeNull()
    expect(filingDay()).toBeNull()
  })

  it('stores the day only, whatever the shape of the value', async () => {
    await save(kind, { filedOn: { _kind: 'dateTime', val: '2020-01-02T23:30:00-06:00' } })
    expect(filingDay()).toBe('2020-01-02T00:00:00.000Z')
    if (model !== 'clerksRecord') expect(db[model].rows[0].tags.filedOn).toBe('2020-01-02')
  })

  it('leaves the filing alone when another tag changes', async () => {
    await save(kind, { filedOn: '2020-01-02' })
    await save(kind, { note: 'x' })
    expect(filingDay()).toBe('2020-01-02T00:00:00.000Z')
    expect(db.filing.update).toHaveBeenCalledTimes(1)
  })

  it('PATCH on the filing changes the row too', async () => {
    await save(kind, { filedOn: '2020-01-02' })
    const res = await patchFiling(
      new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify({ filingDate: '2021-03-04' }) }),
      { params: Promise.resolve({ id: 'c1', filingId: 'f1' }) },
    )
    expect(res.status).toBe(200)
    const row = db[model].rows[0]
    expect(model === 'clerksRecord' ? row.filedOn.toISOString().slice(0, 10) : row.tags.filedOn).toBe('2021-03-04')
    expect(filingDay()).toBe('2021-03-04T00:00:00.000Z')
  })
})

it('refuses text that is not a date, and keeps the date that is stored', async () => {
  seed("Clerk's Record", 'clerksRecord')
  await save('clerksRecord', { filedOn: '2020-01-02' })
  expect((await commitEntity({ id: 'f1', kind: 'clerksRecord', patch: { filedOn: 'last spring' } })).ok).toBe(false)
  expect(db.clerksRecord.rows[0].filedOn.toISOString()).toBe('2020-01-02T00:00:00.000Z')
  expect(filingDay()).toBe('2020-01-02T00:00:00.000Z')
})

it('a save on the hidden Motion row of a notice does not move the date', async () => {
  seed('Notice', 'motionAttachment', { filedOn: '2020-01-02' })
  db.filing.rows[0].filingDate = new Date('2020-01-02T00:00:00.000Z')
  db.motion.rows.push({ id: 'f1', caseId: 'c1', tags: {} })
  await save('motion', { filedOn: '2019-09-09' })
  expect(filingDay()).toBe('2020-01-02T00:00:00.000Z')
})

it('a case has its own filedOn, which is not a filing date', async () => {
  seed('Motion', 'motion')
  const result = await commitEntity({ id: 'c1', kind: 'case', patch: { filedOn: '2020-01-02' } })
  expect(result.ok).toBe(true)
  expect(db.filing.update).not.toHaveBeenCalled()
})

describe('the filing routes', () => {
  const post = (body: unknown) =>
    createFiling(new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }), {
      params: Promise.resolve({ id: 'c1' }),
    })

  it('POST stores the day only, and makes no entity row', async () => {
    seed('Motion', 'motion')
    const res = await post({ filingType: 'Notice', title: 'notice.pdf', filingDate: '2020-01-02T23:30:00-06:00' })
    expect(res.status).toBe(201)
    expect(db.filing.rows[1].filingDate.toISOString()).toBe('2020-01-02T00:00:00.000Z')
    expect(db.motionAttachment.create).not.toHaveBeenCalled()
  })

  it('POST refuses text that is not a date', async () => {
    seed('Motion', 'motion')
    expect((await post({ filingType: 'Notice', title: 'n.pdf', filingDate: 'last spring' })).status).toBe(400)
  })
})
