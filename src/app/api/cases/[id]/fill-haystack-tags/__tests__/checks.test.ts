/**
 * One status for each tag of each filing, and the scan that calls no model.
 *
 * @jest-environment node
 */
import { addFiling, addPerson, askModel, config, db, mockIndex, params, request, reset } from './tag-fill-harness'
import { POST } from '../route'
import { listedTags } from '@/lib/tag-fill/tag-checks'

beforeEach(reset)

async function scan(body: Record<string, unknown> = {}) {
  const res = await POST(request(body), params)
  return { status: res.status, body: (await res.json()) as any }
}
const rules = async () => (await scan({ rulesOnly: true })).body
const find = (body: any, filingId: string, tag: string) =>
  body.checks.find((c: any) => c.filingId === filingId && c.tag === tag)

describe('the tag list', () => {
  it('gives one status for each listed tag of each filing type, and no other tag', async () => {
    addFiling('m', 'Motion', { text: 'sample' })
    addFiling('n', 'Notice', { text: 'sample' })
    addFiling('o', 'Order', { text: 'sample', tags: { appellate: true } })
    const body = await rules()
    for (const [id, kind] of [['m', 'motion'], ['n', 'notice'], ['o', 'order']]) {
      const tags = body.checks.filter((c: any) => c.filingId === id).map((c: any) => c.tag)
      const listed = listedTags(kind).filter((s) => s.tier !== 'marker').map((s) => s.name)
      expect(tags.filter((t: string) => t !== 'appellate').sort()).toEqual(listed.sort())
      expect(tags.includes('appellate')).toBe(id === 'o')
    }
    expect(find(body, 'm', 'judgeRef')).toBeDefined()
    expect(find(body, 'n', 'judgeRef')).toBeUndefined()
    expect(find(body, 'n', 'signedOn')).toBeUndefined()
    expect(find(body, 'o', 'signedOn')).toBeDefined()
  })

  it('reads a value from the tag, then from the column', async () => {
    addFiling('m', 'Motion', { row: { judgeId: 'p1' } })
    addFiling('n', 'Notice', { tags: { authoredBy: '@p2' }, row: { authoredById: 'p1' } })
    const body = await rules()
    expect(find(body, 'm', 'judgeRef')).toMatchObject({ status: 'set', currentValue: '@p1' })
    expect(find(body, 'n', 'authoredBy')).toMatchObject({ status: 'set', currentValue: '@p2' })
  })

  it('says `not-checked` for a tag that nothing can look for', async () => {
    addFiling('n', 'Notice', { text: 'sample' })
    expect(find(await rules(), 'n', 'sentOn')).toMatchObject({ status: 'not-checked', reason: 'no-method' })
  })

  it('lists the tags of the case record as set or missing', async () => {
    db.case.rows[0].tags = { courtRef: '@court' }
    const body = await rules()
    expect(find(body, 'c1', 'courtRef').status).toBe('set')
    expect(find(body, 'c1', 'plaintiffRefs').status).toBe('missing')
    // A request for some filings is not a check of the case.
    addFiling('n', 'Notice')
    expect(find((await scan({ rulesOnly: true, filingIds: ['n'] })).body, 'c1', 'courtRef')).toBeUndefined()
  })
})

describe('rulesOnly', () => {
  it('calls no model and writes nothing, even with dryRun false', async () => {
    addFiling('m', 'Motion', { text: 'FILED 1/2/2020 Carl Sample, District Clerk' })
    db.filing.rows.push({ id: 'bare', caseId: 'c1', filingType: 'Notice', title: 'bare.pdf' })
    await scan({ rulesOnly: true })
    await scan({ rulesOnly: true, dryRun: false, accept: [{ filingId: 'm', field: 'filedOn', proposedValue: '2020-01-02' }] })
    expect(askModel).not.toHaveBeenCalled()
    for (const name of Object.keys(db)) {
      expect(db[name].create?.mock.calls ?? []).toEqual([])
      expect(db[name].update?.mock.calls ?? []).toEqual([])
    }
  })

  it('works with no model set up', async () => {
    config.mockResolvedValue({})
    addFiling('m', 'Motion', { text: 'FILED 1/2/2020 sample' })
    const { status, body } = await scan({ rulesOnly: true })
    expect(status).toBe(200)
    expect(find(body, 'm', 'filedOn').status).toBe('proposed')
    expect((await scan()).status).toBe(400)
  })

  it('covers 60 filings in one request', async () => {
    for (let i = 0; i < 60; i++) addFiling(`f${i}`, 'Notice')
    const body = await rules()
    expect(body.filings).toHaveLength(60)
    expect(new Set(body.checks.map((c: any) => c.filingId)).size).toBe(61)
  })

  it('compares dates: confirmed, conflict, proposed, and open for the model', async () => {
    addFiling('same', 'Notice', { text: 'FILED 1/2/2020 sample', tags: { filedOn: '2020-01-02' } })
    addFiling('other', 'Notice', { text: 'FILED 1/2/2020 sample', tags: { filedOn: '2020-01-03' } })
    addFiling('empty', 'Notice', { text: 'FILED 1/2/2020 sample' })
    addFiling('none', 'Notice', { text: 'sample' })
    const body = await rules()
    expect(find(body, 'same', 'filedOn')).toMatchObject({ status: 'confirmed', reason: 'same-value' })
    expect(find(body, 'other', 'filedOn')).toMatchObject({ status: 'conflict', currentValue: '2020-01-03' })
    expect(find(body, 'empty', 'filedOn').status).toBe('proposed')
    expect(find(body, 'none', 'filedOn')).toMatchObject({ status: 'missing', reason: 'not-asked' })
    expect(body.suggestions.map((s: any) => s.filingId)).toEqual(['other', 'empty'])
  })
})

it('says the same stored value in the check and in the proposal', async () => {
  const text = 'FILED 1/2/2020 sample'
  const column = { filedOn: new Date('2020-03-04T00:00:00Z') }
  addFiling('cr', "Clerk's Record", { text, row: column })
  addFiling('crSame', "Clerk's Record", { text, row: { filedOn: new Date('2020-01-02T00:00:00Z') } })
  addFiling('crCleared', "Clerk's Record", { text, row: column, tags: { filedOn: '' } })
  addFiling('crOpen', "Clerk's Record", { text: 'sample', row: column })
  addFiling('dateOnly', 'Notice', { text: 'sample', filingDate: new Date('2020-03-04T00:00:00Z') })
  const body = await rules()
  const day = (v: any) => v && String(v).slice(0, 10)
  expect(['cr', 'crSame', 'crCleared', 'crOpen', 'dateOnly'].map((id) => {
    const c = find(body, id, 'filedOn')
    return [id, c.status, c.reason, day(c.currentValue)]
  })).toEqual([
    ['cr', 'conflict', 'found', '2020-03-04'],
    ['crSame', 'confirmed', 'same-value', '2020-01-02'],
    ['crCleared', 'conflict', 'found', '2020-03-04'],
    ['crOpen', 'set', 'not-asked', '2020-03-04'],
    ['dateOnly', 'proposed', 'found', null],
  ])
  for (const s of body.suggestions) expect(find(body, s.filingId, s.field).currentValue).toEqual(s.currentValue)
})

describe('the reason for an empty tag', () => {
  it('is different for each of the six causes', async () => {
    addPerson('p1', 'Jane Sample', { judge: true })
    const reasonOf = async (tag = 'judgeRef') => {
      const check = find((await scan({ filingIds: ['m'] })).body, 'm', tag)
      return `${check.status} ${check.reason}`
    }

    addFiling('m', 'Motion', { text: 'FILED 1/2/2020 sample', tags: { filedOn: '2020-01-02' } })
    expect(await reasonOf('filedOn')).toBe('confirmed same-value')
    expect(await reasonOf()).toBe('missing not-found')

    askModel.mockResolvedValue({ content: '{"receivedOn":"last week"}' })
    expect(await reasonOf('receivedOn')).toBe('missing bad-value')

    askModel.mockRejectedValue(new Error('down'))
    expect(await reasonOf()).toBe('error model-failed')

    mockIndex.findByDocument.mockRejectedValue(new Error('bad file'))
    expect(await reasonOf()).toBe('error read-failed')

    mockIndex.findByDocument.mockResolvedValue([])
    expect(await reasonOf()).toBe('no-text no-text')

    mockIndex.initialize.mockRejectedValue(new Error('locked'))
    expect(await reasonOf()).toBe('error index-closed')

    db.document.rows.length = 0
    mockIndex.initialize.mockResolvedValue(undefined)
    expect(await reasonOf()).toBe('no-text no-document')
  })

  it('keeps a stored value `set` when the look failed', async () => {
    addFiling('m', 'Motion', { text: 'sample', tags: { judgeRef: '@p1' } })
    askModel.mockRejectedValue(new Error('down'))
    const { body } = await scan()
    expect(find(body, 'm', 'judgeRef')).toMatchObject({ status: 'set', reason: 'model-failed' })
  })

  it('does not call a model match `confirmed`', async () => {
    addPerson('p1', 'Jane Sample', { judge: true })
    addFiling('m', 'Motion', { text: 'sample', tags: { judgeRef: '@p1' } })
    askModel.mockResolvedValue({ content: '{"judge":{"name":"Jane Sample"}}' })
    const { body } = await scan()
    expect(find(body, 'm', 'judgeRef')).toMatchObject({ status: 'set', reason: 'model-same-value' })
  })

  it('says for each filing whether its text was read', async () => {
    addFiling('a', 'Notice', { text: 'sample' })
    addFiling('b', 'Notice')
    const body = await rules()
    expect(body.filings).toEqual([
      { filingId: 'a', filingTitle: 'a.pdf', kind: 'notice', text: 'read' },
      { filingId: 'b', filingTitle: 'b.pdf', kind: 'notice', text: 'no-text' },
    ])
  })
})

it('does not propose a tag that the filing type does not have', async () => {
  addPerson('p1', 'Jane Sample', { judge: true })
  addFiling('n', 'Notice', { text: 'SIGNED 1/2/2020 sample' })
  askModel.mockResolvedValue({ content: '{"judge":{"name":"Jane Sample"}}' })
  expect((await scan()).body.suggestions).toEqual([])
})
