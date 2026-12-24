/**
 * Keep the tags of a filing when its type changes.
 *
 * Motions, Clerk's Records and Reporter's Records each have a table. All other
 * types share the attachment table. So a new type can move a filing to another
 * table, and the tags must go with it. The old row stays as it was.
 */
import { TAG_SPEC_BY_KIND, type EntityKind } from '@/components/case/tag-spec'
import { classifyFilingEntityKind } from '@/lib/filings/classify-entity-kind'
import { dateOfDay, dayOf } from '@/lib/filings/day'
import { ownModelForFiling, writeFiledOn } from '@/lib/filings/filed-date'
import {
  ensureClerksRecordForFiling,
  ensureMotionAttachmentForFiling,
  ensureMotionForFiling,
  ensureReportersRecordForFiling,
} from '@/lib/haystack/ensure-filing'
import { recoverTagObject, refToId, stripSelfRefs, synthesizeRefsFromColumns } from '@/lib/haystack/refs'
import { enforceFileRefSync } from '@/lib/tag-fill/fileref-sync'

type Tags = Record<string, unknown>
interface Filing { id: string; filingType: string; filingDate?: Date | null; supplementalOrder?: number | null }

const MARKER = { _kind: 'marker' }
const TABLE: Record<string, string> = {
  motion: 'Motion', motionAttachment: 'MotionAttachment', clerksRecord: 'ClerksRecord', reportersRecord: 'ReportersRecord',
}

/**
 * Never copied: the markers that say what the row is, what a read works out, and
 * what the filing row holds. A citation takes its volume and "Supp." from there.
 */
const NOT_THE_USERS = new Set([
  ...Object.keys(TAG_SPEC_BY_KIND), 'attachment', 'equip', 'caseRef', 'orderRefs',
  'volume', 'supplemental', 'supplementalOrder', 'filedOn',
])

const keysOf = (kind: EntityKind) =>
  TAG_SPEC_BY_KIND[kind].map((s) => s.name).filter((name) => !NOT_THE_USERS.has(name))

/** What the panel shows for a row: its tags, and the old columns under them. */
function valuesOf(model: string, row: Tags, filing: Filing): Tags {
  const out: Tags = { ...synthesizeRefsFromColumns(TABLE[model], row), hearingDate: row.hearingDate }
  // A new attachment row starts at 1, or at the order of the supplement.
  if ((row.revisionSeq as number) > 1 && row.revisionSeq !== filing.supplementalOrder) out.revisionSeq = row.revisionSeq
  for (const [k, v] of Object.entries(recoverTagObject(row.tags))) if (v != null) out[k] = v
  return out
}

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b) ||
  (refToId(a) !== null && refToId(a) === refToId(b)) ||
  (dayOf(a) !== null && dayOf(a) === dayOf(b))

function ensureRow(tx: any, model: string, kind: EntityKind, id: string): Promise<any> {
  if (model === 'motion') return ensureMotionForFiling(id, { client: tx })
  if (model === 'clerksRecord') return ensureClerksRecordForFiling(id, { client: tx })
  if (model === 'reportersRecord') return ensureReportersRecordForFiling(id, { client: tx })
  return ensureMotionAttachmentForFiling(id, kind, { client: tx })
}

/**
 * Call it in the transaction that changed the type. `filing` is the row after
 * the change. A value that the new table already has stays.
 *
 * Gives the names of the tags that the filing had and that the panel does not
 * show the same now. They are still on the old row.
 */
export async function keepTagsOnTypeChange(tx: any, filing: Filing, oldType: string): Promise<string[]> {
  const { id } = filing
  const from = classifyFilingEntityKind(oldType).entityKind
  const to = classifyFilingEntityKind(filing.filingType).entityKind
  if (from === to) return []
  const fromModel = ownModelForFiling(oldType)
  const toModel = ownModelForFiling(filing.filingType)
  const where = { id }
  const oldRow = await tx[fromModel].findUnique({ where })

  // The attachment table holds many types, so its row must also name the new one.
  const stale = toModel === 'motionAttachment' ? await tx.motionAttachment.findUnique({ where }) : null
  if (stale && stale.attachmentKind !== to) {
    const tags = { ...recoverTagObject(stale.tags), [to]: MARKER } as Tags
    delete tags[stale.attachmentKind]
    await tx.motionAttachment.update({ where, data: { attachmentKind: to, tags } })
  }
  if (!oldRow) return []

  const had = valuesOf(fromModel, oldRow, filing)
  const fits = new Set<string>(keysOf(to))
  const shown = keysOf(from).filter((k) => had[k] != null)
  if (fromModel === toModel) return shown.filter((k) => !fits.has(k))

  const row = await ensureRow(tx, toModel, to, id)
  const has = valuesOf(toModel, row, filing)
  const copy: Tags = {}
  for (const k of shown) if (fits.has(k) && has[k] == null) copy[k] = had[k]

  const columns: Tags = {}
  if (copy.revisionSeq) {
    columns.revisionSeq = copy.revisionSeq
    delete copy.revisionSeq
  }
  const hearingDay = dayOf(copy.hearingDate)
  if (hearingDay && toModel === 'reportersRecord') {
    // A column here. As a tag it would win over the column, and hide each later edit.
    columns.hearingDate = dateOfDay(hearingDay)
    delete copy.hearingDate
  } else if (hearingDay) {
    copy.hearingDate = hearingDay
  }
  if (copy.fileRef) {
    // On some tables this is a foreign key, and the document can be gone.
    const docId = refToId(copy.fileRef)
    if (docId && (await tx.document.findUnique({ where: { id: docId }, select: { id: true } }))) {
      copy.fileRef = { _kind: 'ref', val: docId }
      enforceFileRefSync(toModel, columns, copy)
    } else {
      delete copy.fileRef
    }
  }
  // A motion that this filing pointed at can be the filing itself on the other side.
  const own: Tags = { ...copy, id }
  stripSelfRefs(own)
  delete own.id

  if (Object.keys(own).length || Object.keys(columns).length) {
    await tx[toModel].update({
      where,
      data: {
        ...columns,
        tags: { ...recoverTagObject(row.tags), ...own },
        // The tag validator picks the spec of an attachment from its kind.
        ...(toModel === 'motionAttachment' && { attachmentKind: to }),
      },
    })
  }
  const oldDay = dayOf(fromModel === 'clerksRecord' ? oldRow.filedOn : had.filedOn)
  // With no day here, leave the one that the new row can have: it is stored nowhere else.
  const day = dayOf(filing.filingDate) ?? oldDay
  if (day) await writeFiledOn(tx, filing, day)

  const now: Tags = { ...has, ...own, ...columns }
  return shown.filter((k) => !same(had[k], now[k]))
}
