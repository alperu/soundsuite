/**
 * Apply and undo must not replace a value that changed since the user saw it.
 *
 * @jest-environment node
 */
import { addFiling, addPerson, db, params, request, reset } from './tag-fill-harness'
import { NextRequest } from 'next/server'
import { POST } from '../route'
import { POST as REVERT } from '../revert/route'
import { GET as LOGS } from '@/app/api/admin/action-logs/route'

jest.mock('@/lib/api/route-guard', () => ({ requireAdminApiAccess: jest.fn(async () => null) }))

beforeEach(reset)

const apply = async (accept: unknown[]) =>
  (await (await POST(request({ dryRun: false, accept }), params)).json()) as any
const undo = async (actionLogId: string) => {
  const res = await REVERT(request({ actionLogId }), params)
  return { status: res.status, body: (await res.json()) as any }
}
const tagsOf = (id: string) => db.motion.rows.find((r: any) => r.id === id).tags
const filedOn = (filingId: string, day: string, currentValue: unknown = null) => ({
  filingId, field: 'filedOn', proposedValue: day, currentValue,
})

describe('apply', () => {
  it('keeps a value the user changed after the scan', async () => {
    addFiling('f1', 'Motion', { tags: { filedOn: '2020-05-05' } })
    const out = await apply([filedOn('f1', '2020-01-02', '2020-01-01')])
    expect(tagsOf('f1').filedOn).toBe('2020-05-05')
    expect(out.applied).toEqual([])
    expect(out.results).toEqual([
      { filingId: 'f1', field: 'filedOn', status: 'skipped', reason: 'changed-since-scan' },
    ])
  })

  it('refuses when the user saw a value and the tag is now empty', async () => {
    addFiling('f1', 'Motion')
    const out = await apply([filedOn('f1', '2020-01-02', '2020-01-01')])
    expect(out.results[0].reason).toBe('changed-since-scan')
    expect(tagsOf('f1')).toEqual({})
  })

  it('refuses a request that does not say what the user saw, when a value is stored', async () => {
    addFiling('f1', 'Motion', { tags: { filedOn: '2020-05-05' } })
    addFiling('f2', 'Motion')
    const out = await apply([
      { filingId: 'f1', field: 'filedOn', proposedValue: '2020-01-02' },
      { filingId: 'f2', field: 'filedOn', proposedValue: '2020-01-02' },
    ])
    expect(out.results).toEqual([
      { filingId: 'f1', field: 'filedOn', status: 'skipped', reason: 'no-current-value' },
      { filingId: 'f2', field: 'filedOn', status: 'applied' },
    ])
  })

  it('makes no person for a refused entry', async () => {
    addPerson('p1', 'Omar Sample')
    addFiling('f1', 'Motion', { tags: { judgeRef: '@p1' } })
    await apply([{
      filingId: 'f1', field: 'judgeRef', proposedValue: null, currentValue: null,
      personSeed: { name: 'Jane Sample', marker: 'judge' },
    }])
    expect(db.person.rows).toHaveLength(1)
    expect(tagsOf('f1').judgeRef).toBe('@p1')
  })

  it('compares people by id', async () => {
    addPerson('p1', 'Omar Sample')
    addFiling('f1', 'Motion', { tags: { judgeRef: '@p1' } })
    const out = await apply([{
      filingId: 'f1', field: 'judgeRef', proposedValue: { _kind: 'ref', val: 'p2' },
      currentValue: { _kind: 'ref', val: 'p1' },
    }])
    expect(out.results[0].status).toBe('applied')
  })

  it('allows a Clerk\'s Record whose stored date is the day the user saw', async () => {
    const stored = new Date('2020-01-01T00:00:00.000Z')
    addFiling('f1', "Clerk's Record", { row: { filedOn: stored } })
    const out = await apply([filedOn('f1', '2020-01-02', stored.toISOString())])
    expect(out.results[0].status).toBe('applied')
    expect(new Date(db.clerksRecord.rows[0].filedOn).toISOString().slice(0, 10)).toBe('2020-01-02')
  })

  it('names the bad entry and saves the others', async () => {
    addFiling('f1', 'Motion')
    addFiling('f2', 'Motion')
    const out = await apply([
      filedOn('f1', '2020-01-02'),
      { filingId: 'f1', field: 'signedOn', proposedValue: null, currentValue: null },
      filedOn('f2', '2020-01-03'),
      filedOn('gone', '2020-01-03'),
      { filingId: 'f1', field: 'colour', proposedValue: 'red', currentValue: null },
    ])
    expect(out.applied).toHaveLength(2)
    expect(out.results.map((r: any) => [r.status, r.reason])).toEqual([
      ['applied', undefined],
      ['failed', 'no-value'],
      ['applied', undefined],
      ['failed', 'filing-not-found'],
      ['failed', 'unknown-field'],
    ])
  })

  it('answers for all 60 filings', async () => {
    const ids = Array.from({ length: 60 }, (_, i) => `f${i}`)
    ids.forEach((id) => addFiling(id, 'Motion'))
    const out = await apply(ids.map((id) => filedOn(id, '2020-01-02')))
    expect(out.results).toHaveLength(60)
    expect(out.applied).toHaveLength(60)
  })
})

describe('undo', () => {
  it('keeps a value the user changed after the apply', async () => {
    addFiling('f1', 'Motion')
    const { applied } = await apply([filedOn('f1', '2020-01-02')])
    tagsOf('f1').filedOn = '2020-05-05'
    const out = await undo(applied[0].actionLogId)
    expect(out).toEqual({ status: 409, body: { ok: false, error: 'changed_since_apply' } })
    expect(tagsOf('f1').filedOn).toBe('2020-05-05')
    expect(db.actionLog.rows[0].status).toBe('committed')
  })

  it('puts the old filed date back in both places', async () => {
    addFiling('f1', 'Motion', { tags: { filedOn: '2020-01-01' }, filingDate: new Date('2020-01-01T00:00:00.000Z') })
    const { applied } = await apply([filedOn('f1', '2020-01-02', '2020-01-01')])
    expect(db.filing.rows[0].filingDate.toISOString()).toBe('2020-01-02T00:00:00.000Z')
    expect((await undo(applied[0].actionLogId)).status).toBe(200)
    expect(tagsOf('f1').filedOn).toBe('2020-01-01')
    expect(db.filing.rows[0].filingDate.toISOString()).toBe('2020-01-01T00:00:00.000Z')
  })

  it('puts back a filing date that had no tag', async () => {
    addFiling('f1', 'Motion', { filingDate: new Date('2020-01-01T00:00:00.000Z') })
    const { applied } = await apply([filedOn('f1', '2020-01-02')])
    expect((await undo(applied[0].actionLogId)).status).toBe(200)
    expect(tagsOf('f1')).toEqual({})
    expect(db.filing.rows[0].filingDate.toISOString()).toBe('2020-01-01T00:00:00.000Z')
  })
})

it('"Recent changes" still lists both changes after three scans of 19 filings', async () => {
  const ids = Array.from({ length: 19 }, (_, i) => `f${i}`)
  ids.forEach((id) => addFiling(id, 'Motion'))
  const { applied } = await apply([filedOn('f0', '2020-01-02'), filedOn('f1', '2020-01-02')])
  await undo(applied[1].actionLogId)
  for (let scan = 0; scan < 3; scan++) {
    for (const id of ids) await POST(request({ filingIds: [id] }), params)
  }
  expect(db.actionLog.rows.length).toBeGreaterThan(100)
  const url = 'http://localhost/x?caseId=c1&logType=tag-fill&status=committed,reverted&limit=50'
  const { logs } = (await (await LOGS(new NextRequest(url))).json()) as any
  expect(logs.map((l: any) => l.status).sort()).toEqual(['committed', 'reverted'])
})
