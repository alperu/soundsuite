/**
 * Every link to a person: the 13 foreign keys, and the person tags.
 *
 * Merge moves the links. Delete refuses while there is one. The picker reads
 * them to show the people of a case first.
 */
import { REF_TARGET_TABLE } from '@/lib/haystack/ref-keys'
import { recoverTagObject, refToId } from '@/lib/haystack/refs'

/** Each table that can link to a person, with its foreign keys. Each one also has tags. */
export const PERSON_COLUMNS = {
  case: [],
  motion: ['judgeId', 'movantId', 'respondentId'],
  motionAttachment: ['authoredById'],
  motionEvent: ['authoredById', 'servedOnId', 'courtClerkId', 'courtReporterId'],
  hearing: ['judgeId', 'courtReporterId', 'courtClerkId'],
  clerksRecord: [],
  reportersRecord: ['reporterId'],
  personRole: ['personId'],
} as const

type Table = keyof typeof PERSON_COLUMNS
const TABLES = Object.keys(PERSON_COLUMNS) as Table[]
const FILING_TABLES: readonly Table[] = ['motion', 'motionAttachment', 'clerksRecord', 'reportersRecord']

type Tags = Record<string, unknown>
/** `prisma`, or the client of an open transaction. */
type Db = Record<Table, unknown>

interface LinkedRow {
  table: Table
  id: string
  /** The columns and tags that hold one of the people. */
  columns: string[]
  tags: string[]
  /** The tags of the row, with each link moved to `to`. */
  moved: Tags
}

/**
 * The id of a person in a tag value, or null. A plain string is an id only
 * under a person tag. Three routes used to write `@person-<id>`.
 */
function personIn(key: string, value: unknown, from: Set<string>): string | null {
  const isPersonTag = REF_TARGET_TABLE[key] === 'Person'
  const isRef = typeof value === 'string'
    ? value.startsWith('@')
    : (value as { _kind?: unknown } | null)?._kind === 'ref'
  if (!isRef && !isPersonTag) return null
  const id = refToId(value)
  return [id, id?.replace(/^person-/, '')].find((x) => x && from.has(x)) ?? null
}

/** `value` with every link moved to `to`. It gives the same object back when nothing changed. */
export function movePerson(key: string, value: unknown, from: Set<string>, to: string): unknown {
  if (personIn(key, value, from)) {
    // A stored `dis` holds the old name, so it does not come along.
    return typeof value === 'string' ? `@${to}` : { _kind: 'ref', val: to }
  }
  // `movantRefV` and the like: an old copy of a link, held as JSON text.
  if (typeof value === 'string' && value.startsWith('{"_kind":"ref"')) {
    try {
      const ref: unknown = JSON.parse(value)
      const next = movePerson(key, ref, from, to)
      return next === ref ? value : JSON.stringify(next)
    } catch {
      return value
    }
  }
  if (Array.isArray(value)) {
    const next = value.map((v) => movePerson(key, v, from, to))
    if (next.every((v, i) => v === value[i])) return value
    const at = next.findIndex((v) => refToId(v) === to)
    return next.filter((v, i) => i === at || refToId(v) !== to)
  }
  if (value && typeof value === 'object') {
    const next = Object.entries(value).map(([k, v]) => [k, movePerson(k, v, from, to)] as const)
    return next.every(([k, v]) => v === (value as Tags)[k]) ? value : Object.fromEntries(next)
  }
  return value
}

async function linkedRows(db: Db, ids: string[], to: string): Promise<LinkedRow[]> {
  const from = new Set(ids)
  const out: LinkedRow[] = []
  for (const table of TABLES) {
    const columns: readonly string[] = PERSON_COLUMNS[table]
    const rows: Array<Tags & { id: string }> = await (db[table] as any).findMany({
      select: Object.fromEntries(['id', 'tags', ...columns].map((c) => [c, true])),
    })
    for (const row of rows) {
      const before = recoverTagObject(row.tags)
      const moved = Object.fromEntries(Object.entries(before).map(([k, v]) => [k, movePerson(k, v, from, to)]))
      const tags = Object.keys(before).filter((k) => moved[k] !== before[k])
      // An old save could store the shown name beside the link.
      for (const k of tags) delete moved[`${k}Label`]
      const held = columns.filter((c) => from.has(row[c] as string))
      if (held.length || tags.length) out.push({ table, id: row.id, columns: held, tags, moved })
    }
  }
  return out
}

/** How many records link to one of these people. `filings` is a part of `records`. */
export async function countPersonLinks(db: Db, ids: string[]): Promise<{ records: number; filings: number }> {
  const rows = await linkedRows(db, ids, '')
  return { records: rows.length, filings: rows.filter((r) => FILING_TABLES.includes(r.table)).length }
}

/** Point every link at `to`. Give it the client of a transaction. */
export async function movePersonLinks(tx: Db, ids: string[], to: string): Promise<{ records: number; roles: number }> {
  const rows = await linkedRows(tx, ids, to)
  for (const { table, id, columns, tags, moved } of rows) {
    await (tx[table] as any).update({
      where: { id },
      data: {
        ...Object.fromEntries(columns.map((c) => [c, to])),
        ...(tags.length && { tags: moved }),
      },
    })
  }
  return { records: rows.length, roles: rows.filter((r) => r.columns.includes('personId')).length }
}

/** The people that a tag value links to. */
function peopleIn(key: string, value: unknown, known: Set<string>): string[] {
  const id = personIn(key, value, known)
  if (id) return [id]
  if (Array.isArray(value)) return value.flatMap((v) => peopleIn(key, v, known))
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => peopleIn(k, v, known))
  }
  return []
}

/** The ids of the people that a case names: in its own tags, on its filings, and in its roles. */
export async function peopleOfCase(db: Db & { person: unknown }, caseId: string): Promise<string[]> {
  const read = (table: Table | 'person', where?: object): Promise<Array<Tags & { id: string }>> =>
    (db[table] as any).findMany({ where })
  const known = new Set((await read('person')).map((p) => p.id))
  const motions = await read('motion', { filing: { caseId } })
  const rows: Partial<Record<Table, Tags[]>> = {
    motion: motions,
    case: await read('case', { id: caseId }),
    motionAttachment: await read('motionAttachment', { caseId }),
    motionEvent: await read('motionEvent', { caseId }),
    clerksRecord: await read('clerksRecord', { caseId }),
    reportersRecord: await read('reportersRecord', { caseId }),
    hearing: await read('hearing', { cases: { some: { caseId } } }),
    personRole: await read('personRole', {
      OR: [{ scopeKind: 'case', scopeId: caseId }, { scopeKind: 'motion', scopeId: { in: motions.map((m) => m.id) } }],
    }),
  }
  const found = new Set<string>()
  for (const table of TABLES) {
    for (const row of rows[table] ?? []) {
      for (const c of PERSON_COLUMNS[table]) if (known.has(row[c] as string)) found.add(row[c] as string)
      for (const id of peopleIn('', recoverTagObject(row.tags), known)) found.add(id)
    }
  }
  return [...found]
}
