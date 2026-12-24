/**
 * A change of a filing's type keeps its tags. All data is invented.
 *
 * @jest-environment node
 */
jest.mock('@/lib/db/prisma', () => ({ prisma: {} }))
jest.mock('@lancedb/lancedb', () => ({ Occur: {}, Operator: {}, rerankers: {} }))
jest.mock('@/services/filings-cache', () => ({
  FilingsCacheService: jest.fn(() => ({ invalidateCaseFilings: jest.fn(async () => undefined) })),
}))
jest.mock('@/lib/sse-events', () => ({ publishFilingEvent: jest.fn(async () => undefined) }))

import { NextRequest } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import { PATCH } from '../[filingId]/route'

type Row = Record<string, any>
const db = prisma as any
const ENTITY = ['motion', 'motionAttachment', 'clerksRecord', 'reportersRecord']
const MARK = { _kind: 'marker' }

/** `structuredClone` gives a Date that is not a Date of this test realm. */
const clone = (r: Row | null) => r && { ...r, ...(r.tags && { tags: structuredClone(r.tags) }) }

function table(rows: Row[]) {
  const find = (id: string) => rows.find((r) => r.id === id) ?? null
  return {
    rows,
    findUnique: jest.fn(async ({ where }: Row) => clone(find(where.id))),
    // By id, or "is this slug taken?", or "the first document". The last two find nothing.
    findFirst: jest.fn(async ({ where }: Row) => (typeof where?.id === 'string' ? clone(find(where.id)) : null)),
    create: jest.fn(async ({ data }: Row) => { rows.push(clone(data)!); return clone(data) }),
    update: jest.fn(async ({ where, data }: Row) => clone(Object.assign(find(where.id)!, clone(data)))),
  }
}

function seed(filing: Row, rows: Record<string, Row> = {}) {
  for (const t of ['filing', 'document', ...ENTITY]) db[t] = table([])
  db.filing.rows.push({
    id: 'f1', caseId: 'c1', title: 'a.pdf', filingDate: null, volumeNumber: null, isSupplemental: false, supplementalOrder: null, ...filing,
  })
  for (const [t, row] of Object.entries(rows)) db[t].rows.push({ id: 'f1', caseId: 'c1', tags: {}, ...row })
  db.$transaction = jest.fn(async (fn: any) => fn(db))
}
const row = (t: string): Row => db[t].rows.find((r: Row) => r.id === 'f1')
const writes = () => ENTITY.flatMap((t) => [...db[t].update.mock.calls, ...db[t].create.mock.calls])

async function edit(body: Row): Promise<Row> {
  const res = await PATCH(
    new NextRequest('http://localhost/x', { method: 'PATCH', body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: 'c1', filingId: 'f1' }) },
  )
  const json = await res.json()
  if (res.status !== 200) throw new Error(JSON.stringify(json))
  return json
}

const DAY = new Date('2020-01-02T00:00:00.000Z')

describe('a motion that becomes a notice', () => {
  beforeEach(() => seed({ filingType: 'Motion', filingDate: DAY }, {
    motion: {
      movantId: 'p2', revisionSeq: 2,
      tags: { motion: MARK, authoredBy: '@p1', filedOn: '2020-01-02', opposingFiled: MARK, motionType: 'compel' },
    },
  }))

  it('keeps the tags that both types have, and names the others', async () => {
    const body = await edit({ filingType: 'Notice' })
    expect(row('motionAttachment')).toMatchObject({ attachmentKind: 'notice', caseId: 'c1', revisionSeq: 2 })
    expect(row('motionAttachment').tags).toEqual({
      attachment: MARK, notice: MARK, authoredBy: '@p1', filedOn: '2020-01-02', opposingFiled: MARK, movantRef: '@p2',
    })
    expect(body.tagsNotCopied).toEqual(['motionType'])
    expect(row('motion').tags.motionType).toBe('compel')
    expect(db.$transaction).toHaveBeenCalledTimes(1)
  })

  it('keeps them on the way back', async () => {
    await edit({ filingType: 'Notice' })
    const body = await edit({ filingType: 'Motion' })
    expect(row('motion').tags).toMatchObject({ authoredBy: '@p1', filedOn: '2020-01-02', motionType: 'compel' })
    expect(body.tagsNotCopied).toBeUndefined()
  })

  it('does not replace a value that the other table has, and says so', async () => {
    await edit({ filingType: 'Notice' })
    row('motionAttachment').tags.authoredBy = '@p9'
    const body = await edit({ filingType: 'Motion' })
    expect(row('motion').tags.authoredBy).toBe('@p1')
    expect(body.tagsNotCopied).toEqual(['authoredBy'])
  })

  it('takes the filed date from the filing, not from the row that was left behind', async () => {
    await edit({ filingType: 'Notice' })
    row('motionAttachment').tags.filedOn = '2021-05-06'
    row('filing').filingDate = new Date('2021-05-06T00:00:00.000Z')
    await edit({ filingType: 'Motion' })
    expect(row('motion').tags.filedOn).toBe('2021-05-06')
    await edit({ filingType: 'Notice', filingDate: null })
    expect(row('motionAttachment').tags).not.toHaveProperty('filedOn')
  })

  it('changes nothing for a new title', async () => {
    await edit({ filingType: 'Motion', title: 'b.pdf' })
    expect(writes()).toEqual([])
  })
})

it('a notice that becomes a brief keeps its row, with the new kind', async () => {
  seed({ filingType: 'Notice' }, {
    motion: { tags: { motion: MARK } },
    motionAttachment: { attachmentKind: 'notice', tags: { attachment: MARK, notice: MARK, authoredBy: '@p1', noticeType: 'hearing' } },
  })
  const body = await edit({ filingType: 'Brief' })
  expect(row('motionAttachment').attachmentKind).toBe('brief')
  expect(row('motionAttachment').tags).toEqual({ attachment: MARK, brief: MARK, authoredBy: '@p1', noticeType: 'hearing' })
  expect(body.tagsNotCopied).toEqual(['noticeType'])
})

it('does not read the hidden Motion row of a notice', async () => {
  seed({ filingType: 'Notice' }, {
    motion: { tags: { motion: MARK, authoredBy: '@hidden' } },
    motionAttachment: { attachmentKind: 'notice', tags: { notice: MARK } },
  })
  await edit({ filingType: "Clerk's Record" })
  expect(row('clerksRecord').tags).not.toHaveProperty('authoredBy')
})

it('a filing with no tags yet gets no new row', async () => {
  seed({ filingType: 'Motion' })
  await edit({ filingType: 'Notice' })
  expect(writes()).toEqual([])
})

it.each([
  ['Motion', 'motion', { tags: { motion: MARK, filedOn: '2020-01-02' } }],
  ["Clerk's Record", 'clerksRecord', { filedOn: DAY }],
])('keeps a filed date that only the %s row has', async (type, model, old) => {
  seed({ filingType: 'Notice' }, { [model]: old, motionAttachment: { attachmentKind: 'notice', tags: { notice: MARK } } })
  await edit({ filingType: type })
  expect(row(model)).toMatchObject(old)
  // The filing holds the same day: search and the scope graph read it there.
  expect(row('filing').filingDate).toEqual(DAY)
  await edit({ filingType: 'Notice', filingDate: null })
  expect(row('filing').filingDate).toBeNull()
  await edit({ filingType: type, filingDate: null })
  expect(row('filing').filingDate).toBeNull()
  expect(row(model).filedOn ?? row(model).tags?.filedOn ?? null).toBeNull()
})

// The Reporter's Record holds this date in a column. A tag would hide each later edit.
it('moves the hearing date of a transcript to the column of a record, and back', async () => {
  seed({ filingType: 'Transcript' }, {
    motionAttachment: { attachmentKind: 'transcript', tags: { transcript: MARK, hearingDate: '2020-01-02' } },
  })
  const there = await edit({ filingType: "Reporter's Record" })
  expect(row('reportersRecord').hearingDate).toEqual(DAY)
  expect(row('reportersRecord').tags ?? {}).not.toHaveProperty('hearingDate')
  expect(there.tagsNotCopied).toBeUndefined()
  const back = await edit({ filingType: 'Transcript' })
  expect(row('motionAttachment').tags.hearingDate).toBe('2020-01-02')
  expect(back.tagsNotCopied).toBeUndefined()
})

it('does not replace a hearing date that the record has, and says so', async () => {
  seed({ filingType: 'Transcript' }, {
    motionAttachment: { attachmentKind: 'transcript', tags: { transcript: MARK, hearingDate: '2020-01-02' } },
    reportersRecord: { hearingDate: new Date('2021-05-06T00:00:00.000Z') },
  })
  const body = await edit({ filingType: "Reporter's Record" })
  expect(row('reportersRecord').hearingDate.toISOString()).toBe('2021-05-06T00:00:00.000Z')
  expect(body.tagsNotCopied).toEqual(['hearingDate'])
})

it('copies the hearing date of a record to a tag as a day', async () => {
  seed({ filingType: "Reporter's Record" }, { reportersRecord: { hearingDate: DAY } })
  await edit({ filingType: 'Transcript' })
  expect(row('motionAttachment').tags.hearingDate).toBe('2020-01-02')
})

// Task 101: the type decides between CR and RR in a citation.
describe.each([["Clerk's Record", 'clerksRecord'], ["Reporter's Record", 'reportersRecord']])('a %s', (type, model) => {
  const FILED = { filingType: type, volumeNumber: 3, isSupplemental: true, supplementalOrder: 2, filingDate: DAY }
  const TAGS = { [model]: MARK, supplemental: MARK, supplementalOrder: 2, authoredBy: '@p1' }
  const citation = () => {
    const { filingType, volumeNumber, isSupplemental, supplementalOrder } = row('filing')
    return { filingType, volumeNumber, isSupplemental, supplementalOrder }
  }
  beforeEach(() => seed(FILED, { [model]: { volume: 3, tags: TAGS } }))

  it.each([
    ['title', { title: 'new.pdf' }],
    ['title, with the type sent again', { title: 'new.pdf', filingType: type }],
    ['description', { description: 'x' }],
    ['filed date', { filingDate: '2021-03-04' }],
  ])('keeps its type, volume and supplement after an edit of the %s', async (_what, body) => {
    const before = citation()
    await edit(body)
    expect(citation()).toEqual(before)
    expect(row(model)).toMatchObject({ volume: 3, tags: TAGS })
    for (const other of ENTITY.filter((t) => t !== model)) expect(db[other].rows).toEqual([])
  })

  it('has the same volume and supplement after a wrong type and back', async () => {
    const before = citation()
    const body = await edit({ filingType: 'Notice' })
    // The filing holds these three. They are not lost, so the answer does not name them.
    expect(body.tagsNotCopied).toBeUndefined()
    expect(row('motionAttachment').tags).not.toHaveProperty('supplemental')
    await edit({ filingType: type })
    expect(citation()).toEqual(before)
    expect(row(model)).toMatchObject({ volume: 3, tags: TAGS })
  })
})
