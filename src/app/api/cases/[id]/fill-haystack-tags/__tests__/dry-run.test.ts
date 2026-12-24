/**
 * What the tag-fill dry run proposes, and what it leaves alone.
 *
 * @jest-environment node
 */
import { addFiling, addPerson, askModel, params, request, reset } from './tag-fill-harness'
import { POST } from '../route'

async function propose(fields: string[]) {
  const res = await POST(request({ fields }), params)
  const json = (await res.json()) as any
  if (!json.ok) throw new Error(json.error)
  return json.suggestions as any[]
}

beforeEach(reset)

describe('filedOn', () => {
  it('does not propose the old column date after the user corrected the tag', async () => {
    addFiling('f1', 'Motion', {
      tags: { filedOn: '2020-01-02' },
      filingDate: new Date('2019-12-31T00:00:00.000Z'),
    })
    expect(await propose(['filedOn'])).toEqual([])
  })

  it('uses the column when the tag is empty, with medium confidence', async () => {
    addFiling('f1', 'Motion', { filingDate: new Date('2020-01-02T00:00:00.000Z') })
    expect(await propose(['filedOn'])).toEqual([
      expect.objectContaining({ field: 'filedOn', proposedValue: '2020-01-02', confidence: 'medium' }),
    ])
  })

  it('proposes nothing, and asks no model, when the stamp equals the tag', async () => {
    addFiling('f1', 'Motion', { tags: { filedOn: '2020-01-02' }, text: 'FILED 1/2/2020 sample text' })
    askModel.mockResolvedValue({ content: '{"filedOn":"2018-08-08"}' })
    expect(await propose(['filedOn'])).toEqual([])
    expect(askModel).not.toHaveBeenCalled()
  })

  it('compares the date column of a Clerk\'s Record by day', async () => {
    addFiling('f1', "Clerk's Record", {
      row: { filedOn: new Date('2020-01-02T00:00:00.000Z') },
      text: 'FILED 1/2/2020 sample text',
    })
    expect(await propose(['filedOn'])).toEqual([])
  })

  it('still proposes a stamp that differs from the tag', async () => {
    addFiling('f1', 'Motion', { tags: { filedOn: '2020-01-02' }, text: 'FILED 1/3/2020 sample text' })
    expect(await propose(['filedOn'])).toEqual([
      expect.objectContaining({ currentValue: '2020-01-02', proposedValue: '2020-01-03' }),
    ])
  })
})

it('signedOn: nothing to do, and no model call, when the found date is stored', async () => {
  addFiling('f1', 'Order', { tags: { signedOn: '2020-01-02' }, text: 'SIGNED 1/2/2020 sample text' })
  expect(await propose(['signedOn'])).toEqual([])
  expect(askModel).not.toHaveBeenCalled()
})

describe('people', () => {
  beforeEach(() => {
    addPerson('p-judge', 'Jane Sample', { judge: true })
    addPerson('p-other', 'Omar Sample', { judge: true })
    addPerson('p-clerk', 'Carl Sample', { courtClerk: true })
    askModel.mockResolvedValue({ content: '{"judge":{"name":"Jane Sample"}}' })
  })

  it('does not propose the judge that is already stored', async () => {
    addFiling('f1', 'Motion', { tags: { judgeRef: '@p-judge' }, text: 'sample text' })
    addFiling('f2', 'Motion', { tags: { judgeRef: { _kind: 'ref', val: 'p-judge' } }, text: 'sample text' })
    expect(await propose(['judgeRef'])).toEqual([])
  })

  it('reads the tag before the column, as the panel does', async () => {
    addFiling('f1', 'Motion', { row: { judgeId: 'p-other' }, tags: { judgeRef: '@p-judge' }, text: 'sample text' })
    expect(await propose(['judgeRef'])).toEqual([])
  })

  it('proposes a different judge', async () => {
    addFiling('f1', 'Motion', { tags: { judgeRef: '@p-other' }, text: 'sample text' })
    expect(await propose(['judgeRef'])).toEqual([
      expect.objectContaining({ field: 'judgeRef', currentValue: '@p-other', proposedDisplay: 'Jane Sample' }),
    ])
  })

  it('does not propose the clerk that is already stored, and asks no model', async () => {
    addFiling('f1', 'Motion', { tags: { clerkRef: '@p-clerk' }, text: 'Carl Sample, District Clerk' })
    expect(await propose(['clerkRef'])).toEqual([])
    expect(askModel).not.toHaveBeenCalled()
  })
})
