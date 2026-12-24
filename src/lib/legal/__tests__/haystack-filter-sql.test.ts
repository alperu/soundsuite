/**
 * The tag filter reads a link in both stored shapes. It runs on a real SQLite.
 *
 * @jest-environment node
 */
import { DummyDriver, Kysely, SqliteAdapter, SqliteIntrospector, SqliteQueryCompiler } from 'kysely'
import { compileFilter } from '../haystack-filter-sql'

// The type package of this repo is older than `node:sqlite`.
const { DatabaseSync } = jest.requireActual<any>('node:sqlite')

const kysely = new Kysely<any>({
  dialect: {
    createAdapter: () => new SqliteAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (db) => new SqliteIntrospector(db),
    createQueryCompiler: () => new SqliteQueryCompiler(),
  },
})
const db = new DatabaseSync(':memory:')
db.exec('CREATE TABLE T (id TEXT, tags TEXT)')
for (const [id, tags] of Object.entries({
  text: { authoredBy: '@p1', title: 'x' },
  object: { authoredBy: { _kind: 'ref', val: 'p1' } },
  'object-at': { authoredBy: { _kind: 'ref', val: '@p1', dis: 'Jane Example' } },
  other: { authoredBy: { _kind: 'ref', val: 'p2' } },
  none: { title: '@p1' },
})) db.prepare('INSERT INTO T VALUES (?, ?)').run(id, JSON.stringify(tags))

async function read(filter: string) {
  const { sql, parameters } = kysely.selectFrom('T').select('id').where((await compileFilter(filter)) as any).compile()
  return db.prepare(sql).all(...(parameters as string[])).map((r: { id: string }) => r.id)
}

it.each([
  ['authoredBy==@p1', ['text', 'object', 'object-at']],
  ['authoredBy==@p2', ['other']],
  ['authoredBy==@p3', []],
  ['authoredBy!=@p1', ['other']],
  ['authoredBy!=@p2', ['text', 'object', 'object-at']],
  ['authoredBy and not title', ['object', 'object-at', 'other']],
  ['title=="x"', ['text']],
])('%s', async (filter, ids) => {
  expect(await read(filter)).toEqual(ids)
})
