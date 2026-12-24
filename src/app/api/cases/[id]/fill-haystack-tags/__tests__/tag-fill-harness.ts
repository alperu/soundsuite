/**
 * Shared set-up for the tag-fill route suites: an in-memory Prisma double, an
 * indexed text per document, and a fake model. Import it before anything else.
 */
jest.mock('@/lib/db/prisma', () => ({ prisma: {} }))
jest.mock('@/lib/legal/kysely', () => ({ db: {} }))
jest.mock('@/lib/logger', () => {
  const l = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn().mockReturnThis() }
  return { LogLevel: { DEBUG: 'DEBUG', INFO: 'INFO', WARN: 'WARN', ERROR: 'ERROR' }, Logger: jest.fn(() => l), createLogger: jest.fn(() => l), logger: l }
})
jest.mock('@lancedb/lancedb', () => ({ Occur: {}, Operator: {}, rerankers: {} }))
jest.mock('@/services/filings-cache', () => ({
  FilingsCacheService: jest.fn(() => ({ invalidateCaseFilings: jest.fn(async () => undefined) })),
}))
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => '/tmp/no-such-index' }))
jest.mock('@/lib/db/config', () => ({ getConfig: jest.fn() }))
jest.mock('@/lib/ai/ai-provider', () => ({ completeAI: jest.fn() }))
jest.mock('@/lib/vector/vector-store', () => ({
  VectorStore: jest.fn(() => ({
    initialize: () => mockIndex.initialize(),
    findByDocument: (id: string) => mockIndex.findByDocument(id),
  })),
}))

import { NextRequest } from 'next/server'
import { completeAI } from '@/lib/ai/ai-provider'
import { getConfig } from '@/lib/db/config'
import { prisma } from '@/lib/db/prisma'

export const db = prisma as any
export const askModel = completeAI as jest.Mock
export const config = getConfig as jest.Mock

/** Text by document id. Replace a method to make the index fail. */
export const texts: Record<string, string> = {}
export const mockIndex = {
  initialize: jest.fn(async () => undefined),
  findByDocument: jest.fn(async (id: string) =>
    texts[id] ? [{ text: texts[id], metadata: { pageNumber: 1, chunkIndex: 0 } }] : [],
  ),
}

function matches(row: any, where: any = {}): boolean {
  return Object.entries(where).every(([key, want]: [string, any]) => {
    if (want && typeof want === 'object' && 'in' in want) return want.in.includes(row[key])
    if (want && typeof want === 'object' && 'contains' in want) return String(row[key] ?? '').includes(want.contains)
    return row[key] === want
  })
}

function table() {
  const rows: any[] = []
  return {
    rows,
    findUnique: jest.fn(async ({ where }: any) => rows.find((r) => matches(r, where)) ?? null),
    findFirst: jest.fn(async ({ where }: any = {}) => rows.find((r) => matches(r, where)) ?? null),
    // Rows go in by time, so a "newest first" read is the list turned round.
    findMany: jest.fn(async ({ where, take, orderBy }: any = {}) => {
      const found = rows.filter((r) => matches(r, where))
      return (orderBy?.createdAt === 'desc' ? found.reverse() : found).slice(0, take)
    }),
    count: jest.fn(async ({ where }: any = {}) => rows.filter((r) => matches(r, where)).length),
    create: jest.fn(async ({ data }: any) => {
      const row = { id: `row-${rows.length + 1}`, ...data }
      rows.push(row)
      return row
    }),
    update: jest.fn(async ({ where, data }: any) => Object.assign(rows.find((r) => matches(r, where)), data)),
  }
}

const TABLES = [
  'case', 'filing', 'document', 'motion', 'motionAttachment', 'clerksRecord', 'reportersRecord',
  'person', 'personRole', 'actionLog', 'pageCache',
]

/** Start with one empty case, an empty index, and a model that finds nothing. */
export function reset() {
  for (const t of TABLES) db[t] = table()
  db.$queryRaw = jest.fn(async () => [])
  db.$transaction = jest.fn(async (fn: any) => fn(db))
  db.case.rows.push({ id: 'c1', name: 'Sample v. Sample', tags: {} })
  for (const id of Object.keys(texts)) delete texts[id]
  mockIndex.initialize.mockReset().mockResolvedValue(undefined)
  mockIndex.findByDocument
    .mockReset()
    .mockImplementation(async (id: string) =>
      texts[id] ? [{ text: texts[id], metadata: { pageNumber: 1, chunkIndex: 0 } }] : [],
    )
  config.mockReset().mockResolvedValue({ aiPrimaryProvider: 'ollama', aiPrimaryModel: 'fake' })
  askModel.mockReset().mockResolvedValue({ content: '{}' })
  for (const m of ['log', 'warn'] as const) jest.spyOn(console, m).mockImplementation(() => undefined)
}

const MODEL: Record<string, string> = {
  Motion: 'motion',
  "Clerk's Record": 'clerksRecord',
  "Reporter's Record": 'reportersRecord',
}

/** Add a filing with its own row, and a document when `text` is given. `text` is
 * the indexed text; `pages` is the stored text of each page. */
export function addFiling(
  id: string,
  filingType: string,
  opts: { row?: Record<string, unknown>; tags?: Record<string, unknown>; text?: string; pages?: Record<number, string>; filingDate?: Date | null } = {},
) {
  db.filing.rows.push({ id, caseId: 'c1', filingType, title: `${id}.pdf`, filingDate: opts.filingDate ?? null })
  db[MODEL[filingType] ?? 'motionAttachment'].rows.push({ id, caseId: 'c1', tags: opts.tags ?? {}, ...opts.row })
  if (opts.text !== undefined) {
    const pages = Object.entries(opts.pages ?? {}).map(([n, text]) => ({ pageNumber: Number(n), text }))
    for (const p of pages) db.pageCache.rows.push({ documentId: `doc-${id}`, ...p })
    db.document.rows.push({ id: `doc-${id}`, filingId: id, pageCount: Math.max(1, ...pages.map((p) => p.pageNumber)) })
    texts[`doc-${id}`] = opts.text
  }
}

export function addPerson(id: string, displayName: string, tags: Record<string, unknown> = {}) {
  db.person.rows.push({ id, displayName, tags: { person: true, ...tags } })
}

export const request = (body: unknown) =>
  new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify(body) })
export const params = { params: Promise.resolve({ id: 'c1' }) }
