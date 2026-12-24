/**
 * The filed date lives in two places: the column `Filing.filingDate`, and
 * `filedOn` on the entity row that has the same id (a tag, or a column on a
 * Clerk's Record). These helpers keep the two equal. `commitEntity` uses the
 * first, and the filing routes use the second.
 */
import { classifyFilingEntityKind } from '@/lib/filings/classify-entity-kind'
import { dateOfDay, dayOf } from '@/lib/filings/day'
import { recoverTagObject } from '@/lib/haystack/refs'

/**
 * The model that holds a filing's own row. Each attachment filing also has a
 * hidden Motion row with the same id, and that one is not the filing's own.
 */
export function ownModelForFiling(filingType: string | null | undefined): string {
  const kind = classifyFilingEntityKind(filingType).entityKind
  return kind === 'motion' || kind === 'clerksRecord' || kind === 'reportersRecord'
    ? kind
    : 'motionAttachment'
}

/** Write the column. Call it in the transaction that writes the entity row. */
export async function writeFilingDate(db: any, filingId: string, day: string | null): Promise<void> {
  await db.filing.update({ where: { id: filingId }, data: { filingDate: dateOfDay(day) } })
}

/** The day in `filedOn` on the filing's own row, or null. */
export async function readFiledOn(db: any, filing: { id: string; filingType: string }): Promise<string | null> {
  const row = await db[ownModelForFiling(filing.filingType)].findUnique({ where: { id: filing.id } })
  return row ? dayOf(recoverTagObject(row.tags).filedOn) ?? dayOf(row.filedOn) : null
}

/**
 * Write `filedOn` on the filing's own row, in the transaction that writes the
 * column. Does nothing when no row exists yet: a row made here would have no
 * document link.
 */
export async function writeFiledOn(
  db: any,
  filing: { id: string; filingType: string },
  day: string | null,
): Promise<void> {
  const model = ownModelForFiling(filing.filingType)
  const row = await db[model].findUnique({ where: { id: filing.id } })
  if (!row) return
  if (model === 'clerksRecord') {
    await db.clerksRecord.update({ where: { id: filing.id }, data: { filedOn: dateOfDay(day) } })
    return
  }
  const tags: Record<string, unknown> = { ...recoverTagObject(row.tags) }
  if (day) tags.filedOn = day
  else delete tags.filedOn
  await db[model].update({
    where: { id: filing.id },
    // The tag validator picks the spec of an attachment from its kind.
    data: { tags, ...(row.attachmentKind ? { attachmentKind: row.attachmentKind } : {}) },
  })
}
