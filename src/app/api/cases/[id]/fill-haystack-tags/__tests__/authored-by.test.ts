/**
 * Tag-fill proposes "Filed by" (authoredBy). Only the user links the person.
 *
 * @jest-environment node
 */
import { addFiling, addPerson, askModel, db, mockIndex, params, request, reset } from './tag-fill-harness'
import { POST } from '../route'

beforeEach(reset)

const post = async (body: unknown) => (await (await POST(request(body), params)).json()) as any
const scan = async (body = {}) => post({ fields: ['authoredBy'], ...body })
const apply = async (entry: object) =>
  (await post({ dryRun: false, accept: [{ filingId: 'n', field: 'authoredBy', currentValue: null, ...entry }] })).results[0]
const authoredBy = () => db.motionAttachment.rows.find((r: any) => r.id === 'n').tags.authoredBy
const signedBy = (name: string) =>
  askModel.mockResolvedValue({ content: JSON.stringify({ author: { name, evidenceQuote: `/s/ ${name}` } }) })

describe('the proposal', () => {
  it('gives the name, the person it matches, and the line of text', async () => {
    addPerson('p1', 'Jane Example')
    addFiling('n', 'Notice', { text: '/s/ Jane Example' })
    signedBy('Jane Example')
    const { suggestions } = await scan()
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]).toMatchObject({
      field: 'authoredBy',
      proposedValue: null,
      proposedDisplay: 'Jane Example',
      sourceExcerpt: '/s/ Jane Example',
      needsChoice: true,
      personSeed: { name: 'Jane Example', matches: [{ id: 'p1', displayName: 'Jane Example' }] },
    })
  })

  it('shows up to 3 people with a like name', async () => {
    for (const [i, name] of ['Jane Q. Sample', 'Jane R. Sample', 'Jane S. Sample', 'Jane T. Sample', 'Omar Other'].entries()) {
      addPerson(`p${i}`, name)
    }
    addFiling('n', 'Notice', { text: 'sample' })
    signedBy('Jane Sample')
    const [s] = (await scan()).suggestions
    expect(s.personSeed.matches.map((m: any) => m.id)).toEqual(['p0', 'p1', 'p2'])
    expect(s.personSeed.existingMatch).toBeNull()
  })

  it('is on every filing type, and in the default fields', async () => {
    for (const [id, type] of [['m', 'Motion'], ['o', 'Order'], ['cr', "Clerk's Record"], ['rr', "Reporter's Record"]]) {
      addFiling(id, type, { text: 'sample' })
    }
    signedBy('Jane Example')
    const { suggestions } = await post({})
    expect(suggestions.filter((s: any) => s.field === 'authoredBy').map((s: any) => s.filingId)).toEqual(['m', 'o', 'cr', 'rr'])
  })

  it('reads a stored person from the tag, then from the column', async () => {
    addPerson('p1', 'Jane Example')
    addFiling('n', 'Notice', { text: 'sample', row: { authoredById: 'p1' } })
    signedBy('Jane Example')
    expect((await scan()).suggestions).toEqual([])
  })

  it('does not take a side for a name', async () => {
    addFiling('n', 'Notice', { text: 'sample' })
    for (const name of ['Attorney for Respondent', 'Counsel for Movant', 'Respondent']) {
      signedBy(name)
      expect((await scan()).suggestions).toEqual([])
    }
  })

  it('gives the model the signature block from the end of a long document', async () => {
    addFiling('n', 'Notice', { text: 'sample' })
    const rows = Array.from({ length: 50 }, (_, i) => ({
      chunkId: `c${i}`, text: `FILED SIGNED sample ${i} `.repeat(20), metadata: { pageNumber: i + 1, chunkIndex: i },
    }))
    rows[49].text = 'Respectfully submitted, Jane Example'
    // The table gives rows in no set order.
    mockIndex.findByDocument.mockResolvedValue(rows.reverse() as any)
    await scan()
    const prompt = askModel.mock.calls[0][0].messages[1].content
    expect(prompt).toContain('Respectfully submitted, Jane Example')
    expect(askModel.mock.calls[0][0].messages[0].content).toContain('"author"')
  })
})

describe('the name that auto-ingest stored', () => {
  it('becomes a proposal with no model call', async () => {
    addPerson('p1', 'Jane Example')
    addFiling('n', 'Notice', { tags: { ssEtl: { filedBy: 'respondent', author: 'Jane Example, Attorney for Respondent' } } })
    const { suggestions } = await scan({ rulesOnly: true })
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]).toMatchObject({ needsChoice: true, personSeed: { name: 'Jane Example', matches: [{ id: 'p1' }] } })
    await scan()
    expect(askModel).not.toHaveBeenCalled()
  })

  it('is not a person when it is only the side', async () => {
    addFiling('n', 'Notice', { tags: { ssEtl: { filedBy: 'respondent', author: 'Attorney for Respondent' } } })
    addFiling('m', 'Motion', { tags: { ssEtl: { filedBy: 'respondent' } } })
    expect((await scan({ rulesOnly: true })).suggestions).toEqual([])
  })

  it('does not touch a "Filed by" that is set', async () => {
    addFiling('n', 'Notice', { tags: { authoredBy: '@p1', ssEtl: { author: 'Jane Example' } } })
    const { suggestions, checks } = await scan({ rulesOnly: true })
    expect(suggestions).toEqual([])
    expect(checks.find((c: any) => c.tag === 'authoredBy').status).toBe('set')
  })
})

describe('apply', () => {
  beforeEach(() => {
    addPerson('p1', 'Jane Example')
    addPerson('p2', 'Omar Sample')
    addFiling('n', 'Notice')
  })

  it('saves the person the user chose, and makes no new one', async () => {
    const personSeed = { name: 'Jane Example', marker: null }
    expect(await apply({ proposedValue: { _kind: 'ref', val: 'p2' }, personSeed })).toMatchObject({ status: 'applied' })
    expect(authoredBy()).toEqual({ _kind: 'ref', val: 'p2' })
    expect(db.person.rows).toHaveLength(2)
  })

  it('links and creates nobody without a choice, even for an equal name', async () => {
    for (const name of ['Jane Example', 'Jane Q. Example', 'New Sample']) {
      expect(await apply({ proposedValue: null, personSeed: { name, marker: null } })).toMatchObject({
        status: 'failed', reason: 'needs-choice',
      })
    }
    expect(authoredBy()).toBeUndefined()
    expect(db.person.rows).toHaveLength(2)
  })

  it('creates a person when the user asked for a new one', async () => {
    expect(await apply({ proposedValue: null, personSeed: { name: 'Jane Q. Example', marker: null, create: true } })).toMatchObject({
      status: 'applied',
    })
    expect(db.person.rows).toHaveLength(3)
    expect(authoredBy()).toEqual({ _kind: 'ref', val: db.person.rows[2].id })
  })

  it('refuses a person that does not exist', async () => {
    expect(await apply({ proposedValue: { _kind: 'ref', val: 'gone' } })).toMatchObject({ status: 'failed', reason: 'person-not-found' })
    expect(authoredBy()).toBeUndefined()
  })
})

describe('the other person tags', () => {
  const judge = (name: string) => askModel.mockResolvedValue({ content: JSON.stringify({ judge: { name } }) })
  const save = async (name: string) =>
    (await post({
      dryRun: false,
      accept: [{ filingId: 'm', field: 'judgeRef', proposedValue: null, currentValue: null, personSeed: { name, marker: 'judge' } }],
    })).results[0]

  beforeEach(() => addFiling('m', 'Motion', { text: 'sample' }))

  it('still link an equal name by themselves', async () => {
    addPerson('p1', 'Hon. Jane Sample', { judge: true })
    judge('JANE SAMPLE')
    const [s] = (await post({ fields: ['judgeRef'] })).suggestions
    expect(s.personSeed.existingMatch).toMatchObject({ id: 'p1' })
    expect(s.needsChoice).toBeUndefined()
    expect(await save('JANE SAMPLE')).toMatchObject({ status: 'applied' })
    expect(db.person.rows).toHaveLength(1)
  })

  it('do not link a name that is only alike', async () => {
    addPerson('p1', 'Jane Q. Sample', { judge: true })
    judge('Jane Sample')
    const [s] = (await post({ fields: ['judgeRef'] })).suggestions
    expect(s).toMatchObject({ needsChoice: true, personSeed: { existingMatch: null, matches: [{ id: 'p1' }] } })
    expect(await save('Jane Sample')).toMatchObject({ status: 'failed', reason: 'needs-choice' })
    expect(db.person.rows).toHaveLength(1)
  })

  it('still make a new person when nobody is alike', async () => {
    addPerson('p1', 'Omar Other')
    expect(await save('Jane Sample')).toMatchObject({ status: 'applied' })
    expect(db.person.rows).toHaveLength(2)
  })
})
