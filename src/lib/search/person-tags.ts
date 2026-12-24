/** Who a filing row names under a person tag, for search. */
import { recoverTagObject, refToId } from '@/lib/haystack/refs'

/** The person tags that also have an old foreign key. */
const COLUMN = {
  judgeRef: 'judgeId',
  movantRef: 'movantId',
  respondentRef: 'respondentId',
  authoredBy: 'authoredById',
} as const

export type PersonTag = keyof typeof COLUMN

/** The tag wins. The column counts only when the tag is empty: it can be old. */
export function personInRow(row: { tags?: unknown }, tag: PersonTag): string | null {
  const column = (row as Record<string, unknown>)[COLUMN[tag]]
  return refToId(recoverTagObject(row.tags)[tag]) ?? (typeof column === 'string' ? column : null)
}
