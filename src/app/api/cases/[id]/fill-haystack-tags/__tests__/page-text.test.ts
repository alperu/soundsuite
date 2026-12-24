/**
 * The date rules read the stored page text, by place.
 *
 * @jest-environment node
 */
import { addFiling, askModel, mockIndex, params, request, reset } from './tag-fill-harness'
import { POST } from '../route'

beforeEach(reset)

async function rules() {
  const body = (await (await POST(request({ rulesOnly: true }), params)).json()) as any
  const check = (filingId: string, tag = 'filedOn') =>
    body.checks.find((c: any) => c.filingId === filingId && c.tag === tag)
  const proposal = (filingId: string, field = 'filedOn') =>
    body.suggestions.find((s: any) => s.filingId === filingId && s.field === field)
  return { check, proposal }
}

const RECEIPT = 'Timestamp Submitted Status\n1/2/2020 8:48:48 AM SENT'
const long = (last: string) => {
  const pages: Record<number, string> = {}
  for (let i = 1; i <= 80; i++) pages[i] = `sample page ${i}`
  return { ...pages, 80: last }
}

it('finds the receipt on the last of 80 pages, with no model call', async () => {
  addFiling('m', 'Motion', { text: 'sample', pages: long(RECEIPT) })
  const { proposal } = await rules()
  expect(proposal('m')).toMatchObject({ proposedValue: '2020-01-02', confidence: 'low' })
  expect(proposal('m').sourceExcerpt).toContain('page 80')
  expect(askModel).not.toHaveBeenCalled()
})

it('gives a court stamp high confidence', async () => {
  addFiling('m', 'Motion', { text: 'sample', pages: { 1: 'FILED IN 1st COURT OF EXAMPLES 1/2/2020' } })
  expect((await rules()).proposal('m')).toMatchObject({ proposedValue: '2020-01-02', confidence: 'high' })
})

it('does not take the stamp of another filing inside a record volume', async () => {
  for (const [id, type] of [['rr', "Reporter's Record"], ['cr', "Clerk's Record"]]) {
    addFiling(id, type, { text: 'sample', pages: { ...long(RECEIPT), 40: 'FILED 3/3/2018' } })
  }
  const { check, proposal } = await rules()
  for (const id of ['rr', 'cr']) {
    expect(proposal(id)).toBeUndefined()
    expect(check(id).status).toBe('missing')
  }
})

describe('when the stamp and the receipt have different dates', () => {
  const pages = { ...long(RECEIPT), 1: 'FILED 1/5/2020' }

  it('says conflict, shows both, and proposes neither', async () => {
    addFiling('m', 'Motion', { text: 'sample', pages })
    addFiling('other', 'Motion', { text: 'sample', pages, tags: { filedOn: '2019-09-09' } })
    const { check, proposal } = await rules()
    const found = [
      { value: '2020-01-05', source: 'court stamp, page 1' },
      { value: '2020-01-02', source: 'e-filing receipt, page 80' },
    ]
    expect(check('m')).toMatchObject({ status: 'conflict', reason: 'sources-differ', currentValue: null, found })
    expect(check('other')).toMatchObject({ status: 'conflict', currentValue: '2019-09-09', found })
    expect(proposal('m')).toBeUndefined()
    expect(proposal('other')).toBeUndefined()
  })

  it('is settled when the user has stored one of the two', async () => {
    addFiling('m', 'Motion', { text: 'sample', pages, tags: { filedOn: '2020-01-02' } })
    expect((await rules()).check('m')).toMatchObject({ status: 'confirmed', currentValue: '2020-01-02' })
  })

  it('does not ask the model', async () => {
    addFiling('m', 'Motion', { text: 'sample', pages })
    await POST(request({ fields: ['filedOn'] }), params)
    expect(askModel).not.toHaveBeenCalled()
  })
})

describe('when a page has no stored text', () => {
  it('reads the indexed chunks of that page', async () => {
    addFiling('m', 'Motion', { text: 'sample', pages: { 1: '', 2: 'sample', 9: 'sample' } })
    mockIndex.findByDocument.mockResolvedValue([
      { text: 'FILED 1/2/2020', metadata: { pageNumber: 1, chunkIndex: 0 } },
      { text: 'FILED 3/3/2018', metadata: { pageNumber: 5, chunkIndex: 1 } },
    ])
    expect((await rules()).proposal('m')).toMatchObject({ proposedValue: '2020-01-02' })
  })

  it('says no-text when there are no chunks either', async () => {
    addFiling('m', 'Motion', { text: '' })
    expect((await rules()).check('m')).toMatchObject({ status: 'no-text', reason: 'no-text' })
  })
})

describe('signedOn', () => {
  it('reads the last pages of an order', async () => {
    addFiling('o', 'Order', { text: 'sample', pages: long('SIGNED this 2nd day of January, 2020') })
    expect((await rules()).proposal('o', 'signedOn')).toMatchObject({ proposedValue: '2020-01-02' })
  })

  it('does not take the receipt date for an unfilled signature line', async () => {
    const pages = { ...long(RECEIPT), 79: 'IT IS SO ORDERED. SIGNED this ___ day of ______, 2020.' }
    addFiling('o', 'Order', { text: 'sample', pages })
    expect((await rules()).proposal('o', 'signedOn')).toBeUndefined()
  })
})
